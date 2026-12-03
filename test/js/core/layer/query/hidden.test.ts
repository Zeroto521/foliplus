// test/js/core/layer/query/hidden — read-only hidden Filter projection.
import { describe, expect, it } from "vitest";
import { createHiddenFilterQuery } from "#core/layer/query/hidden.js";
import {
  HIDDEN_BIT,
  createLeafHiddenIndex,
} from "#core/layer/runtime/leafHiddenState.js";

const leafOf = (): L.Layer => ({ id: Math.random() }) as unknown as L.Layer;

describe("hidden Filter query", () => {
  it("projects only the Filter bit and never a second hidden set", () => {
    const index = createLeafHiddenIndex();
    const query = createHiddenFilterQuery(index);
    const a = leafOf();
    const b = leafOf();
    expect(query.has("L")).toBe(false);
    expect(query.size()).toBe(0);
    expect(query.filterSetOf("L")).toBeUndefined();

    index.setBit("L", a, HIDDEN_BIT.Filter, true);
    index.setBit("L", b, HIDDEN_BIT.Fold, true);
    expect(query.has("L")).toBe(true);
    expect(query.size()).toBe(1);
    expect(query.hasBit("L", a)).toBe(true);
    expect(query.hasBit("L", b)).toBe(false);
    expect([...(query.filterSetOf("L") ?? [])]).toEqual([a]);
  });

  it("returns a defensive copy that cannot mutate the mask", () => {
    const index = createLeafHiddenIndex();
    const query = createHiddenFilterQuery(index);
    const a = leafOf();
    index.setBit("L", a, HIDDEN_BIT.Filter, true);
    const view = query.filterSetOf("L") as Set<L.Layer>;
    view.clear();
    expect(query.hasBit("L", a)).toBe(true);
  });
});
