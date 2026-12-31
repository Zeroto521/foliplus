// test/js/control/LayerControl/controller.retention — filter state released on retirement.
import { asDouble } from "#test/fixture.js";
import { between, makeFeatures } from "./controller.fixture.js";
import { initFixture, polygonLayer } from "./ui/fixture.js";
import { describe, expect, it } from "vitest";

const filteredFixture = (id: string) => {
  const fixture = initFixture({
    data: [{ id, name: "F", role: "overlay", layer: polygonLayer() }],
  });
  fixture.ui.c.filterCache.setFeatures(id, makeFeatures());
  fixture.manager.setLayerFilter(id, between("value", [2, 5]));
  expect(fixture.manager.hiddenFilterQuery.has(id)).toBe(true);
  return fixture;
};

describe("filter hidden-set retirement", () => {
  it("unregisterLayer drops the strong hidden-set entry", () => {
    const { manager } = filteredFixture("flt1");
    manager.unregisterLayer("flt1");
    expect(manager.hiddenFilterQuery.has("flt1")).toBe(false);
  });

  it("deleteLayer drops the strong hidden-set entry", () => {
    const { manager } = filteredFixture("flt1");
    manager.deleteLayer("flt1");
    expect(manager.hiddenFilterQuery.has("flt1")).toBe(false);
  });

  it("ten add/delete rounds retain no hidden set or cached elements", () => {
    const { manager, ui } = initFixture({ data: [] });
    const cache = asDouble<{ leafClassCache: { size: () => number } }>(
      manager,
    ).leafClassCache;
    for (let round = 0; round < 10; round += 1) {
      const id = `cycle${round}`;
      manager.registerLayer({
        id,
        name: "C",
        role: "overlay",
        layer: polygonLayer(),
      });
      ui.c.filterCache.setFeatures(id, makeFeatures());
      manager.setLayerFilter(id, between("value", [2, 5]));
      expect(manager.hiddenFilterQuery.has(id)).toBe(true);
      expect(manager.deleteLayer(id)).toBe(true);
      expect(manager.hiddenFilterQuery.has(id)).toBe(false);
    }
    expect(manager.hiddenFilterQuery.size()).toBe(0);
    expect(cache.size()).toBe(0);
  });
});
