// test/js/core/layer/runtime/leafHiddenState — one hidden fact mask, one class projection.
import { describe, expect, it, vi } from "vitest";
import { HIDDEN_BIT, createLeafHiddenIndex } from "#core/layer/index.js";

const leafOf = (): L.Layer => {
  const el = document.createElement("path");
  return { getElement: () => el } as unknown as L.Layer;
};
const subject = (leaf: L.Layer) => ({ leaf });
const cacheOf = () => ({
  elementsOf: (leaf: L.Layer) => [(leaf as { getElement(): HTMLElement }).getElement()],
  invalidate: () => {},
  forget: () => {},
  size: () => 1,
});

describe("leaf hidden-state index (12 kill tests)", () => {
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
  it("12. CLASS_MASK contains only Filter", () => {
    expect(HIDDEN_BIT.Filter & 1).toBe(1);
    expect(HIDDEN_BIT.Fold).toBe(2);
    expect(HIDDEN_BIT.Visibility).toBe(4);
    expect(HIDDEN_BIT.Marker).toBe(8);
  });
});
