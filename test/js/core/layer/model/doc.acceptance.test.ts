// test/js/core/layer/model/doc.acceptance — acceptance matrix for the persisted
// layer-order document: writing order from CONF.data, dormant / late / runtime
// registration, rank and clamp invariants, and the merge/persist round trip.
//
// These are pure-model assertions: no controller, no registration timing, no DOM.
// The scenario matrix mirrors design section 5.2 but asserts rank properties in
// addition to row order, so a tie-break drift cannot hide behind equal rows.
import { describe, expect, it } from "vitest";
import {
  type LayerDeclaration,
  ORDER_KIND,
  type OrderDoc,
  type Present,
  childrenOf,
  defaultDoc,
  isOrderDoc,
  layerKeyOf,
  loadOrderDoc,
  mergeOrderDocs,
  orderDepth,
  parsePersistedFilter,
  rankAfter,
  rankStart,
  resolveView,
  restore,
  sanitizeOrderDoc,
  saveOrderDoc,
  suppress,
} from "#core/layer/index.js";
import { clearOrderDoc } from "#core/layer/model/persist.js";

type Role = "overlay" | "base";

const decl = (id: string, role: Role, folder?: string): LayerDeclaration => ({
  id,
  role,
  folder,
});

const presentOfIds = (ids: readonly string[]): Present => {
  const set = new Set<string>(ids.map(layerKeyOf));
  return (key: string) => set.has(key);
};

/** Merge an empty saved doc over the defaults: the default projection. */
const defaultMerged = (decls: readonly LayerDeclaration[]): OrderDoc =>
  mergeOrderDocs(defaultDoc([]), defaultDoc(decls), parsePersistedFilter);

/** Strictly increasing sibling ranks in document order (no ties, no inversions). */
const expectRankLadder = (doc: OrderDoc, parent: string | null): void => {
  const kids = childrenOf(doc, parent).map(k => doc.nodes[k].rank);
  for (let i = 1; i < kids.length; i += 1) {
    expect(kids[i - 1] < kids[i], `${kids[i - 1]} < ${kids[i]}`).toBe(true);
  }
};

describe("doc acceptance: CONF.data writing order scenario matrix", () => {
  it("layers declared first keep writing order", () => {
    const doc = defaultMerged([
      decl("a", "overlay"),
      decl("b", "base"),
      decl("c", "base"),
    ]);
    const v = resolveView(doc, presentOfIds(["a", "b", "c"]));
    expect(v.rows.map(r => r.key)).toEqual(["layer:a", "layer:b", "layer:c"]);
    expect(v.leaves).toEqual(v.rows.map(r => r.key));
    expectRankLadder(doc, null);
  });

  it("control-before-layers and interleaved declarations keep the same order", () => {
    const controlFirst = defaultMerged([decl("a", "overlay"), decl("b", "base")]);
    const interleaved = defaultMerged([
      decl("a", "overlay"),
      decl("b", "base"),
      decl("c", "overlay"),
    ]);
    expect(childrenOf(controlFirst, null)).toEqual(["layer:a", "layer:b"]);
    expect(childrenOf(interleaved, null)).toEqual(["layer:a", "layer:b", "layer:c"]);
    expectRankLadder(controlFirst, null);
    expectRankLadder(interleaved, null);
  });

  it("a late registration lands at its declared slot, not at the end", () => {
    const decls = [decl("a", "overlay"), decl("late", "overlay"), decl("c", "overlay")];
    const doc = defaultMerged(decls);
    expect(resolveView(doc, presentOfIds(["a", "c"])).rows.map(r => r.key)).toEqual([
      "layer:a",
      "layer:c",
    ]);
    expect(
      resolveView(doc, presentOfIds(["a", "late", "c"])).rows.map(r => r.key),
    ).toEqual(["layer:a", "layer:late", "layer:c"]);
    expect(doc.nodes[layerKeyOf("late")].rank < doc.nodes[layerKeyOf("c")].rank).toBe(
      true,
    );
  });

  it("a dormant saved node is absent from the projection and returns to its slot", () => {
    const defaults = defaultDoc([decl("a", "overlay"), decl("b", "overlay")]);
    const saved: OrderDoc = {
      nodes: {
        [layerKeyOf("b")]: { kind: ORDER_KIND.LAYER, parent: null, rank: rankStart() },
      },
    };
    const doc = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(doc.nodes[layerKeyOf("b")].rank).toBe(rankStart());
    expect(resolveView(doc, presentOfIds(["a"])).rows.map(r => r.key)).toEqual([
      "layer:a",
    ]);
    expect(resolveView(doc, presentOfIds(["a", "b"])).rows.map(r => r.key)).toEqual([
      "layer:b",
      "layer:a",
    ]);
  });

  it("a runtime layer with no saved slot appends after the role's last rank", () => {
    const defaults = defaultMerged([decl("a", "overlay"), decl("b", "base")]);
    const key = layerKeyOf("runtime");
    const doc: OrderDoc = {
      nodes: {
        ...defaults.nodes,
        [key]: {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: rankAfter(defaults.nodes[layerKeyOf("b")].rank),
        },
      },
    };
    expect(childrenOf(doc, null).at(-1)).toBe(key);
    expect(resolveView(doc, presentOfIds(["a", "b", "runtime"])).leaves.at(-1)).toBe(
      key,
    );
    expectRankLadder(doc, null);
  });
});

describe("doc acceptance: boundaries and invariants", () => {
  it("the empty document merges to an empty projection", () => {
    const doc = mergeOrderDocs(defaultDoc([]), defaultDoc([]), parsePersistedFilter);
    expect(doc).toEqual({ nodes: {} });
    expect(resolveView(doc, () => true)).toEqual({
      rows: [],
      leaves: [],
      branches: [],
    });
    expect(isOrderDoc(doc)).toBe(true);
  });

  it("a saved node wins over the default node with the same key (no duplicate rows)", () => {
    const defaults = defaultDoc([decl("a", "overlay"), decl("b", "overlay")]);
    const saved: OrderDoc = {
      nodes: {
        [layerKeyOf("a")]: { kind: ORDER_KIND.LAYER, parent: null, rank: "z9" },
      },
    };
    const doc = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(doc.nodes[layerKeyOf("a")].rank).toBe("z9");
    const rows = resolveView(doc, presentOfIds(["a", "b"])).rows.map(r => r.key);
    expect(rows).toEqual(["layer:b", "layer:a"]);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("a rank collision re-ranks default-only nodes after the saved slot", () => {
    const defaults = defaultDoc([decl("a", "overlay"), decl("b", "overlay")]);
    const saved: OrderDoc = {
      nodes: {
        [layerKeyOf("saved")]: {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: rankStart(),
        },
      },
    };
    const doc = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    const ranks = childrenOf(doc, null).map(k => doc.nodes[k].rank);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(childrenOf(doc, null)).toEqual(["layer:saved", "layer:a", "layer:b"]);
  });

  it("a malformed saved rank cannot poison the default-only tail", () => {
    // The saved node keeps its recorded rank (user intent), but an invalid
    // rank must not be fed to rankAfter when default-only nodes are re-ranked.
    const saved: OrderDoc = {
      nodes: { [layerKeyOf("a")]: { kind: ORDER_KIND.LAYER, parent: null, rank: "a" } },
    };
    const doc = mergeOrderDocs(
      saved,
      defaultDoc([decl("b", "overlay")]),
      parsePersistedFilter,
    );
    expect(doc.nodes[layerKeyOf("a")].rank).toBe("a");
    expect(doc.nodes[layerKeyOf("b")].rank).toBe(rankAfter(rankStart()));
    expect(childrenOf(doc, null)).toEqual(["layer:a", "layer:b"]);
  });

  it("over-deep leaves are clamped with distinct ranks and no node past the cap", () => {
    const doc: OrderDoc = {
      nodes: {
        "folder:overlay:f": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: rankStart(),
          name: "F",
          role: "overlay",
        },
        "folder:overlay:g": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:f",
          rank: rankStart(),
          name: "G",
          role: "overlay",
        },
        "folder:overlay:h": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:g",
          rank: rankStart(),
          name: "H",
          role: "overlay",
        },
        [layerKeyOf("x")]: {
          kind: ORDER_KIND.LAYER,
          parent: "folder:overlay:h",
          rank: rankStart(),
        },
        [layerKeyOf("y")]: {
          kind: ORDER_KIND.LAYER,
          parent: "folder:overlay:h",
          rank: rankAfter(rankStart()),
        },
      },
    };
    const out = sanitizeOrderDoc(doc, parsePersistedFilter) as OrderDoc;
    expect(out.nodes[layerKeyOf("x")].parent).toBe("folder:overlay:g");
    expect(out.nodes[layerKeyOf("y")].parent).toBe("folder:overlay:g");
    for (const k of Object.keys(out.nodes)) {
      expect(orderDepth(out, k)).toBeLessThanOrEqual(3);
    }
    expectRankLadder(out, "folder:overlay:g");
  });

  it("suppress / restore keeps the same rank and parent across a persist round trip", () => {
    const map = { getContainer: () => ({ id: "map-accept-2" }) };
    clearOrderDoc(map);
    const defaults = defaultDoc([decl("a", "overlay"), decl("b", "overlay")]);
    const key = layerKeyOf("b");
    const before = { ...defaults.nodes[key] };
    const suppressed = suppress(defaults, key);
    expect(saveOrderDoc(map, suppressed)).toBe(true);
    const loaded = loadOrderDoc(map, parsePersistedFilter);
    expect(loaded).not.toBeNull();
    expect(loaded!.nodes[key].tombstone).toBe(true);
    const restored = restore(loaded!, key);
    expect(restored.nodes[key].rank).toBe(before.rank);
    expect(restored.nodes[key].parent).toBe(before.parent);
    expect(
      resolveView(restored, presentOfIds(["a", "b"])).rows.map(r => r.key),
    ).toEqual(["layer:a", "layer:b"]);
    clearOrderDoc(map);
  });
});
