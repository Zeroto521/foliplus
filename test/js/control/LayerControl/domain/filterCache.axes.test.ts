// test/js/control/LayerControl/domain/filterCache.axes.test.ts
//
// dataRevision axis of the retired runtime row store, asserted at its owner:
// FilterCache (domain/filterCache.ts). The base suite covers the row shapes;
// this file keeps the old store-suite assertions for the revision axis.
import { describe, expect, it } from "vitest";
import { FilterCache } from "#control/LayerControl/domain/filterCache.js";

describe("FilterCache — the dataRevision axis", () => {
  it("reads 0 for an id that was never bumped (initial state)", () => {
    expect(new FilterCache().getRevision("l1")).toBe(0);
  });

  it("invalidate creates the row even when none existed (ensure semantics)", () => {
    const cache = new FilterCache();
    expect(cache.getFeatures("l1")).toBeUndefined();
    cache.invalidate("l1");
    expect(cache.getRevision("l1")).toBe(1);
  });

  it("bump increments by one per call (monotonic revision)", () => {
    const cache = new FilterCache();
    cache.invalidate("l1");
    cache.invalidate("l1");
    expect(cache.getRevision("l1")).toBe(2);
  });

  it("bump is per-id: two layers move independently", () => {
    const cache = new FilterCache();
    cache.invalidate("a");
    cache.invalidate("b");
    cache.invalidate("b");
    expect(cache.getRevision("a")).toBe(1);
    expect(cache.getRevision("b")).toBe(2);
  });

  it("drop clears the revision with the row (cache cannot answer a deleted id)", () => {
    const cache = new FilterCache();
    cache.invalidate("l1");
    cache.dispose("l1");
    expect(cache.getRevision("l1")).toBe(0);
  });

  it("clear wipes every row (coordinator destroy)", () => {
    const cache = new FilterCache();
    cache.invalidate("a");
    cache.invalidate("b");
    cache.clear();
    expect(cache.getRevision("a")).toBe(0);
    expect(cache.getRevision("b")).toBe(0);
  });
});
