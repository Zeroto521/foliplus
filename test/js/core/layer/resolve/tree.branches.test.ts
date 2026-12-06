// test/js/core/layer/resolve/tree.branches.test.ts — byRank tie-break arms.
//
// byRank has two tie-break levels after rank: declaration index (either an
// explicit order array or the doc's node insertion order) and then the key
// itself. The aggregate suite exercises the declaration-index arms; these
// cases pin the explicit-order arms and the final id tie-break, which the
// resolver reads through childrenOf(doc, parent, order).
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  childrenOf,
  leafKeysOf,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

const layer = (rank: string) =>
  ({ kind: ORDER_KIND.LAYER, parent: null, rank }) as const;

describe("childrenOf with an explicit declaration order", () => {
  it("tie-breaks equal ranks by the explicit order, not by doc insertion", () => {
    // The explicit-order arm of byRank's declaration-index ternaries in
    // resolve/tree.ts: equal ranks
    // resolve by position in the passed array, not by the doc's insertion order.
    const d = doc({
      // Doc insertion order: a, b, c. Explicit order: c, a, b.
      "layer:a": layer("a0"),
      "layer:b": layer("a0"),
      "layer:c": layer("a0"),
    });
    const out = childrenOf(d, null, ["layer:c", "layer:a", "layer:b"]);
    expect(out).toEqual(["layer:c", "layer:a", "layer:b"]);
  });

  it("falls back to doc insertion order when the explicit order is empty", () => {
    // The declIndex arm of both ternaries: an empty order array means the
    // doc's node insertion order decides, which is what defaultDoc produces.
    const d = doc({
      "layer:c": layer("a0"),
      "layer:a": layer("a0"),
      "layer:b": layer("a0"),
    });
    expect(childrenOf(d, null)).toEqual(["layer:c", "layer:a", "layer:b"]);
  });

  it("still ranks first when ranks differ, ignoring the explicit order", () => {
    // The rank arm of byRank: different ranks decide before the tie-break
    // arms are consulted, so an explicit order cannot override a rank order.
    const d = doc({
      "layer:a": layer("a2"),
      "layer:b": layer("a0"),
      "layer:c": layer("a1"),
    });
    const out = childrenOf(d, null, ["layer:a", "layer:b", "layer:c"]);
    expect(out).toEqual(["layer:b", "layer:c", "layer:a"]);
  });

  it("falls back to the id when declaration index also ties", () => {
    // The final id tie-break arm of byRank: two equal-rank keys with the same explicit
    // index (both absent from the array) resolve lexicographically.
    const d = doc({
      "layer:b": layer("a0"),
      "layer:a": layer("a0"),
    });
    // An order array that names neither key: both fall through to declIndex 0,
    // so the id decides.
    const out = childrenOf(d, null, ["layer:other"]);
    expect(out).toEqual(["layer:a", "layer:b"]);
  });
});

describe("leafKeysOf honours the same sibling order", () => {
  it("applies the doc's insertion-order tie-break through the DFS walk", () => {
    // leafKeysOf does not take an order array (only the resolver's childrenOf
    // does), so an equal-rank tie inside a folder breaks by the doc's node
    // insertion order — the same order defaultDoc writes.
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "layer:y": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a0" },
      "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a0" },
    });
    expect(leafKeysOf(d, () => true)).toEqual(["layer:y", "layer:x"]);
  });
});
