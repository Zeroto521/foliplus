// test/js/core/layer/runtime/leafClassDiff — reusable leaf-state class diff applier.
import { describe, expect, it, vi } from "vitest";
import { applyLeafClassDiff, createLeafElementCache } from "#core/layer/index.js";

const leafOf = (el: HTMLElement): L.Layer =>
  ({ getElement: () => el }) as unknown as L.Layer;

describe("leaf class diff applier", () => {
  it("writes nothing when the hidden state did not change", () => {
    const cache = createLeafElementCache();
    const a = document.createElement("path");
    const b = document.createElement("path");
    const spyA = vi.spyOn(a.classList, "toggle");
    const spyB = vi.spyOn(b.classList, "toggle");
    const leaves = [leafOf(a), leafOf(b)];
    const hidden = new Set(leaves);

    applyLeafClassDiff(leaves, hidden, hidden, "marker", cache);

    expect(spyA).not.toHaveBeenCalled();
    expect(spyB).not.toHaveBeenCalled();
  });

  it("writes only the flipped leaf and never scans all elements", () => {
    const cache = createLeafElementCache();
    const elements = Array.from({ length: 1000 }, () => document.createElement("path"));
    const leaves = elements.map(leafOf);
    const spies = elements.map(el => vi.spyOn(el.classList, "toggle"));
    const elementsSpy = vi.spyOn(cache, "elementsOf");
    const previous = new Set(leaves);
    const next = new Set(leaves.slice(1));

    applyLeafClassDiff(leaves, previous, next, "marker", cache);

    expect(spies[0]).toHaveBeenCalledWith("marker", false);
    for (const spy of spies.slice(1)) expect(spy).not.toHaveBeenCalled();
    expect(elementsSpy).toHaveBeenCalledTimes(1);
  });

  it("rewrites every element on the forced replay path", () => {
    const cache = createLeafElementCache();
    const elements = Array.from({ length: 20 }, () => document.createElement("path"));
    const leaves = elements.map(leafOf);
    const spies = elements.map(el => vi.spyOn(el.classList, "toggle"));
    const hidden = new Set(leaves);

    applyLeafClassDiff(leaves, hidden, hidden, "marker", cache, true);

    for (const spy of spies) expect(spy).toHaveBeenCalledWith("marker", true);
  });

  it("caches leaf elements and drops them only on explicit invalidation", () => {
    const cache = createLeafElementCache();
    const leaf = leafOf(document.createElement("path"));
    cache.elementsOf(leaf);
    cache.elementsOf(leaf);
    expect(cache.size()).toBe(1);
    cache.forget(leaf);
    expect(cache.size()).toBe(0);
    cache.elementsOf(leaf);
    cache.invalidate();
    expect(cache.size()).toBe(0);
  });
});
