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
 *  parent again. */
const scannedStep = (doc: OrderDoc, key: string): OrderDoc => {
  const node = doc.nodes[key];
  const siblings = childrenOf(doc, node.parent);
  const index = siblings.indexOf(key);
  return moveToIndex(doc, key, node.parent, index + 1);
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

  it("steps a node after one scan, not two", () => {
    const { doc } = buildOrderFixture(MIXED);
    const stepped = stepNode(doc, "layer:ov-root-0", 1);
    const rescanned = scannedStep(doc, "layer:ov-root-0");
    // Same document either way: the handed-over siblings are the ones the move
    // would have scanned itself.
    expect(stepped).toEqual(rescanned);
    // 2.9 x N measured; 4 x N is the ceiling and the two-scan form is the RED
    // control.
    expect(readCount(doc, d => stepNode(d, "layer:ov-root-0", 1))).toBeLessThanOrEqual(
      4 * 2000,
    );
    expect(readCount(doc, d => scannedStep(d, "layer:ov-root-0"))).toBeGreaterThan(
      4 * 2000,
    );
  });
});
