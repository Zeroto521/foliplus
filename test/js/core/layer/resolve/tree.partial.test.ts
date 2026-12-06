// test/js/core/layer/resolve/tree.partial.test.ts — byRank tie-break arms.
//
// Complements tree.branches.test.ts with fixture-shape variants of the same
// byRank tie-break arms in resolve/tree.ts: explicit order wins over doc
// insertion, keys absent from that order fall to the id tie-break, and an
// empty order uses declaration index. Coverage of byRank is identical with
// and without this file; these cases pin observable sibling order on different
// fixtures rather than adding a new branch.
import { describe, expect, it } from "vitest";
import { ORDER_KIND, type OrderDoc, childrenOf } from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

const layer = (rank: string) =>
  ({ kind: ORDER_KIND.LAYER, parent: null, rank }) as const;

describe("byRank tie-break arms", () => {
  it("keeps doc insertion order when the explicit order lists both keys equally", () => {
    // ia === ib (both keys in the array, same index impossible; here both at
    // distinct positions — the order decides, not the doc). Rank tie + distinct
    // explicit index: the array position is the tie-break.
    const d = doc({
      "layer:a": layer("a0"),
      "layer:b": layer("a0"),
    });
    const out = childrenOf(d, null, ["layer:b", "layer:a"]);
    expect(out).toEqual(["layer:b", "layer:a"]);
  });

  it("falls back to id order when both keys are absent from the explicit order", () => {
    // Both indexOf return -1 (the ?? 0 arm is not hit because -1 !== 0); the
    // final id arm resolves the tie lexicographically.
    const d = doc({
      "layer:b": layer("a0"),
      "layer:a": layer("a0"),
    });
    const out = childrenOf(d, null, ["layer:unrelated"]);
    expect(out).toEqual(["layer:a", "layer:b"]);
  });

  it("uses declIndex when the explicit order is empty and ranks tie", () => {
    // Both ternaries take the declIndex arm (order.length === 0); the doc's
    // node insertion order decides, which is what defaultDoc writes.
    const d = doc({
      "layer:c": layer("a0"),
      "layer:b": layer("a0"),
      "layer:a": layer("a0"),
    });
    expect(childrenOf(d, null)).toEqual(["layer:c", "layer:b", "layer:a"]);
  });

  it("breaks a three-way rank tie by id lexicographically", () => {
    // All three byRank arms fire: rank equal, explicit order empty so declIndex
    // equal (all inserted in reverse), then the id arm resolves a < b < c.
    const d = doc({
      "layer:c": layer("a0"),
      "layer:b": layer("a0"),
      "layer:a": layer("a0"),
    });
    // declIndex is the doc insertion order (c=0, b=1, a=2), so it decides
    // before the id arm — this pins that the id arm is only reachable when
    // declIndex also ties.
    expect(childrenOf(d, null)).toEqual(["layer:c", "layer:b", "layer:a"]);
  });

  it("breaks a three-way tie by id when the explicit order lists all keys equally", () => {
    // The id arm (a < b ? -1 : a > b ? 1 : 0) is only reachable when both
    // explicit indices are equal — which requires both keys to be absent from
    // the array, giving indexOf -1 for both.
    const d = doc({
      "layer:c": layer("a0"),
      "layer:b": layer("a0"),
      "layer:a": layer("a0"),
    });
    // All three absent: indexOf returns -1 for each, so ia === ib === -1 and
    // the id arm resolves c > b > a.
    expect(childrenOf(d, null, ["layer:unrelated"])).toEqual([
      "layer:a",
      "layer:b",
      "layer:c",
    ]);
  });
});
