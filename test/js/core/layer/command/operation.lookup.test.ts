// test/js/core/layer/command/operation.lookup.test.ts - one command reads the
// node map a bounded number of times, and the indexed paths agree with the
// scans they replaced.
//
// The command layer answers "which nodes are children of this parent" for
// several parents in some commands and for one parent in others. `childrenOf`
// scans the whole node map per call, so a command that asks once per candidate
// folder paid O(folders x nodes); the empty-folder clean was the worst case
// (2,500-node doc with 500 folders: 1,256,000 property reads for one clean).
// It now reads one index built from the same snapshot, and a step hands the
// siblings it just read to the move instead of letting it scan again.
//
// The counts below are deterministic (a Proxy over `doc.nodes`, no clock), and
// each one carries the mechanism it replaced as a RED control, so a threshold
// cannot pass by measuring nothing. The equivalence half is a differential
// oracle: the same command computed through the public scan and compared
// node-for-node, so "faster" cannot mean "different document".
import { buildOrderFixture } from "#test/perf/fixture.js";
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  ROLE,
  childrenOf,
  moveToIndex,
  pruneEmptyFolders,
  stepNode,
} from "#core/layer/index.js";

/** 500 folders x 4 layers: the layout where the per-folder scan hurt most. */
const FOLDERS = {
  folders: 500,
  layersPerFolder: 4,
  groups: 0,
  layersPerGroup: 0,
  rootOverlays: 0,
  rootBases: 0,
  rankWidth: 4,
};
const FOLDER_NODES = 2500;

/** The 2,000-node mixed layout for the step. */
const MIXED = {
  folders: 80,
  layersPerFolder: 10,
  groups: 20,
  layersPerGroup: 15,
  rootOverlays: 500,
  rootBases: 300,
  rankWidth: 4,
};

/** One command's property reads of `doc.nodes`. */
const readCount = (doc: OrderDoc, run: (d: OrderDoc) => unknown): number => {
  let count = 0;
  const nodes = new Proxy(doc.nodes, {
    get(target, property, receiver) {
      count += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  run({ ...doc, nodes });
  return count;
};

/** The empty-folder clean as it was written: one full scan per candidate. */
const scannedPrune = (doc: OrderDoc): OrderDoc => {
  const empty = Object.keys(doc.nodes).filter(
    k =>
      doc.nodes[k].kind === ORDER_KIND.FOLDER &&
      doc.nodes[k].role === ROLE.OVERLAY &&
      childrenOf(doc, k).length === 0,
  );
  const out: OrderDoc = { nodes: { ...doc.nodes } };
  for (const k of empty) delete out.nodes[k];
  return out;
};

/** The step as it was written: find the index, then let the move scan the same
 *  parent again (no handed-over siblings). Mirrors `stepNode` exactly - same
 *  unknown/boundary guards - so the two paths are a differential oracle for
 *  every node and direction, not only for a mid-parent key. */
const scannedStep = (doc: OrderDoc, key: string, delta: number): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined) return doc;
  const siblings = childrenOf(doc, node.parent);
  const index = siblings.indexOf(key);
  if (index < 0) return doc;
  const target = index + delta;
  if (target < 0 || target >= siblings.length) return doc;
  return moveToIndex(doc, key, node.parent, target);
};

describe("the order commands read the node map a bounded number of times", () => {
  it("cleans empty folders with one index instead of one scan per folder", () => {
    const { doc } = buildOrderFixture(FOLDERS);
    expect(Object.keys(doc.nodes)).toHaveLength(FOLDER_NODES);
    // A folder with no member is the only thing a clean looks for, so the
    // fixture must contain one for the measured path to be the real path.
    const withEmpty: OrderDoc = {
      nodes: {
        ...doc.nodes,
        "folder:overlay:empty": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0000",
          name: "empty",
          role: ROLE.OVERLAY,
        },
      },
    };
    const cleaned = pruneEmptyFolders(withEmpty, "overlay");
    expect(cleaned.nodes["folder:overlay:empty"]).toBeUndefined();
    expect(Object.keys(cleaned.nodes)).toHaveLength(FOLDER_NODES);
    // 3.8 x N measured; 5 x N is the ceiling, and the per-folder scan it
    // replaced (502 x N) is the RED control below.
    expect(
      readCount(withEmpty, d => pruneEmptyFolders(d, "overlay")),
    ).toBeLessThanOrEqual(5 * FOLDER_NODES);
    expect(readCount(withEmpty, scannedPrune)).toBeGreaterThan(5 * FOLDER_NODES);
  });

  it("cleans exactly the folders the per-folder scan would clean", () => {
    const { doc } = buildOrderFixture(FOLDERS);
    const mixed: OrderDoc = {
      nodes: {
        ...doc.nodes,
        "folder:overlay:empty-a": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0000",
          name: "empty-a",
          role: ROLE.OVERLAY,
        },
        "folder:base:empty-b": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0001",
          name: "empty-b",
          role: ROLE.BASE,
        },
      },
    };
    expect(pruneEmptyFolders(mixed, "overlay")).toEqual(scannedPrune(mixed));
    // Nothing empty for this role: the same document comes back untouched.
    expect(pruneEmptyFolders(doc, "base")).toBe(doc);
  });

  it("steps a node after one scan, and agrees with the re-scan for every kind of parent and boundary", () => {
    const { doc } = buildOrderFixture(MIXED);
    // One layer key per parent kind (root, folder member, group member), a mid
    // and a boundary sibling, and both directions: the handed-over siblings
    // must agree with the scan for each, so a stale array cannot hide behind
    // one fixture or one position. Containers are left out: the public re-scan
    // oracle (`moveToIndex`) refuses branch kinds by contract, while `stepNode`
    // moves them, so only layer keys have a public equivalent to compare
    // against. The last root/base key is the end boundary that returns the
    // document unchanged; the first folder/group member is the start boundary.
    const keys = [
      "layer:ov-root-0", // root overlay, mid
      "layer:ov-root-499", // root overlay, last before the bases
      "layer:base-root-299", // root base, last = the end boundary
      "layer:ov-f0-l0", // folder member, first = the start boundary
      "layer:ov-f0-l9", // folder member, last = the end boundary
      "layer:base-g0-l0", // group member, first
      "layer:base-g0-l14", // group member, last = the end boundary
    ];
    // Both paths call the same rank-between, so a fixture stand-in rank that is
    // not a valid order key throws in each; the oracle must agree on that too.
    const outcome = (fn: () => OrderDoc): { ok: boolean; value?: OrderDoc } => {
      try {
        return { ok: true, value: fn() };
      } catch {
        return { ok: false };
      }
    };
    for (const key of keys) {
      for (const delta of [1, -1]) {
        const stepped = outcome(() => stepNode(doc, key, delta));
        const rescanned = outcome(() => scannedStep(doc, key, delta));
        expect(stepped.ok).toBe(rescanned.ok);
        if (stepped.ok) expect(stepped.value).toEqual(rescanned.value);
      }
    }
    // 2.9 x N measured; 4 x N is the ceiling and the two-scan form is the RED
    // control.
    expect(readCount(doc, d => stepNode(d, "layer:ov-root-0", 1))).toBeLessThanOrEqual(
      4 * 2000,
    );
    expect(readCount(doc, d => scannedStep(d, "layer:ov-root-0", 1))).toBeGreaterThan(
      4 * 2000,
    );
  });
});
