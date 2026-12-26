// test/js/core/layer/runtime/leafHiddenState — one hidden fact mask, one class projection.
import { asLayer } from "#test/core/fixture.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { HIDDEN_BIT, createLeafHiddenIndex } from "#core/layer/index.js";

const leafOf = (): L.Layer => {
  const el = document.createElement("path");
  return asLayer({ getElement: () => el });
};
const subject = (leaf: L.Layer) => ({ leaf });
const cacheOf = () => ({
  elementsOf: (leaf: L.Layer) => [(leaf as { getElement(): HTMLElement }).getElement()],
  invalidate: () => {},
  forget: () => {},
  size: () => 1,
});

describe("leaf hidden-state index (12 kill tests)", () => {
  it("0. does not keep its own copy of the subject unwrap", () => {
    // The unwrap is a leaf fact, not a hidden-state fact: it lives in
    // leafClassDiff and is imported. A local copy would silently drift.
    const source = readFileSync(
      "foliplus/js/core/layer/runtime/leafHiddenState.ts",
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(source).not.toContain("const subjectLeaf =");
    expect(source).toContain("subjectLeaf");
    expect(source).toMatch(/subjectLeaf,\n\} from "\.\/leafClassDiff\.js"/);
  });

  it("1. no-op Filter apply writes zero classes", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.replaceFilter("L", [subject(a)], new Set([a]));
    idx.project("L", [subject(a)], "hidden", cacheOf());
    const el = (a as { getElement(): HTMLElement }).getElement();
    const spy = vi.spyOn(el.classList, "toggle");
    idx.replaceFilter("L", [subject(a)], new Set([a]));
    const writes = idx.project("L", [subject(a)], "hidden", cacheOf());
    expect(writes).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
  it("2. one flipped leaf writes exactly one class", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    const b = leafOf();
    idx.replaceFilter("L", [subject(a), subject(b)], new Set([a, b]));
    idx.project("L", [subject(a), subject(b)], "hidden", cacheOf());
    const elB = (b as { getElement(): HTMLElement }).getElement();
    const spy = vi.spyOn(elB.classList, "toggle");
    idx.replaceFilter("L", [subject(a), subject(b)], new Set([a]));
    const writes = idx.project("L", [subject(a), subject(b)], "hidden", cacheOf());
    expect(writes).toBe(1);
    expect(spy).toHaveBeenCalledWith("hidden", false);
  });
  it("3. clearFilter only removes the Filter class", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    const b = leafOf();
    idx.replaceFilter("L", [subject(a), subject(b)], new Set([a]));
    idx.project("L", [subject(a), subject(b)], "hidden", cacheOf());
    idx.clearFilter("L");
    const writes = idx.project("L", [subject(a), subject(b)], "hidden", cacheOf());
    expect(writes).toBe(1);
    expect(idx.filterSetOf("L")?.size).toBe(0);
  });
  it("4. forceAll rewrites every subject despite equal sets", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.replaceFilter("L", [subject(a)], new Set([a]));
    idx.project("L", [subject(a)], "hidden", cacheOf());
    const writes = idx.project("L", [subject(a)], "hidden", cacheOf(), true);
    expect(writes).toBe(1);
  });
  it("5. non-Filter bits never project a class", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.setBit("L", a, HIDDEN_BIT.Fold, true);
    idx.setBit("L", a, HIDDEN_BIT.Visibility, true);
    const writes = idx.project("L", [subject(a)], "hidden", cacheOf());
    expect(writes).toBe(0);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Fold)).toBe(true);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Visibility)).toBe(true);
  });
  it("6. multiple bits coexist; Filter read is exact", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.replaceFilter("L", [subject(a)], new Set([a]));
    idx.setBit("L", a, HIDDEN_BIT.Fold, true);
    idx.setBit("L", a, HIDDEN_BIT.Visibility, true);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Filter)).toBe(true);
    expect(idx.filterSetOf("L")?.has(a)).toBe(true);
  });
  it("7. element replay records Marker bit without class writes", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.noteElementReplay("L", a);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Marker)).toBe(true);
    expect(idx.project("L", [subject(a)], "hidden", cacheOf())).toBe(0);
    expect(idx.stateOf("L").elementEpoch).toBe(1);
  });
  it("8. delete clears the whole per-layer state", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.setBit("L", a, HIDDEN_BIT.Filter, true);
    expect(idx.delete("L")).toBe(true);
    expect(idx.has("L")).toBe(false);
    expect(idx.size()).toBe(0);
  });
  it("9. projection advances revision; no-op still advances once", () => {
    const idx = createLeafHiddenIndex();
    idx.project("L", [], "hidden", cacheOf());
    idx.project("L", [], "hidden", cacheOf());
    expect(idx.stateOf("L").revision).toBe(2);
  });
  it("10. per-map isolation: states never share leaves", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.setBit("A", a, HIDDEN_BIT.Filter, true);
    expect(idx.hasBit("B", a, HIDDEN_BIT.Filter)).toBe(false);
  });
  it("11. clearing Filter keeps Fold fact alive", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.setBit("L", a, HIDDEN_BIT.Filter, true);
    idx.setBit("L", a, HIDDEN_BIT.Fold, true);
    idx.clearFilter("L");
    expect(idx.hasBit("L", a, HIDDEN_BIT.Filter)).toBe(false);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Fold)).toBe(true);
  });
  it("12. hidden bit constants are distinct powers of two", () => {
    expect(HIDDEN_BIT.Filter & 1).toBe(1);
    expect(HIDDEN_BIT.Fold).toBe(2);
    expect(HIDDEN_BIT.Visibility).toBe(4);
    expect(HIDDEN_BIT.Marker).toBe(8);
  });
  it("13. shrinking snapshot clears stale Filter bit and class", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    const b = leafOf();
    idx.replaceFilter("L", [subject(a), subject(b)], new Set([a]));
    const writes1 = idx.project("L", [subject(a), subject(b)], "hidden", cacheOf());
    expect(writes1).toBe(1);
    idx.replaceFilter("L", [subject(b)], new Set([]));
    const writes2 = idx.project("L", [subject(b)], "hidden", cacheOf());
    expect(writes2).toBe(1);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Filter)).toBe(false);
    expect(idx.filterSetOf("L")?.has(a)).toBe(false);
  });
  it("15. bare-leaf subjects are accepted by both replaceFilter and project", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    // `subjectLeaf` accepts either a wrapped {leaf} record or a bare leaf.
    idx.replaceFilter("L", [a], new Set([a]));
    expect(idx.filterSetOf("L")?.has(a)).toBe(true);
    expect(idx.project("L", [a], "hidden", cacheOf())).toBe(1);
  });
  it("16. clearFilter and filterSetOf tolerate an id never recorded", () => {
    const idx = createLeafHiddenIndex();
    expect(() => idx.clearFilter("ghost")).not.toThrow();
    expect(idx.filterSetOf("ghost")).toBeUndefined();
    expect(idx.has("ghost")).toBe(false);
  });
  it("14. read-only views cannot mutate the hidden mask", () => {
    const idx = createLeafHiddenIndex();
    const a = leafOf();
    idx.setBit("L", a, HIDDEN_BIT.Filter, true);
    const view = idx.filterSetOf("L") as Set<L.Layer>;
    const b = leafOf();
    view.add(b);
    expect(idx.hasBit("L", b, HIDDEN_BIT.Filter)).toBe(false);
    expect(idx.hasBit("L", a, HIDDEN_BIT.Filter)).toBe(true);
  });
});
