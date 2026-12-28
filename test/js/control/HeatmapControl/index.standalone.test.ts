// test/js/control/HeatmapControl/index.standalone.test — Heatmap filters work with no
// LayerControl: the real ensureLayerApi stub owns the per-map FilterRuntime.
import { RANGE, USER_RANGE, makeManager, prepare, snapshot } from "./fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";

afterEach(() => {
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("HeatmapControl standalone filter runtime (no LayerControl)", () => {
  it("declares, writes, reads, resets, revalidates and disposes hosts on the real stub", () => {
    const m: HeatmapManager = makeManager({ filter: RANGE }, undefined, {
      pureStub: true,
    });
    expect(m.map.foliplus?.layerApi).toBe(m.layerApi);
    expect(m.layerApi.isLayerControlMounted).toBe(false);
    prepare(m);

    m.seedDeclaredFilter();
    expect(m.layerApi.getFilterValue(m.layerId, "pts")).toEqual(RANGE);
    expect(m.layerApi.getFilterSlot(m.layerId, "pts")?.intentOwned).toBe(false);
    const declaredModel = m.layerApi.getFilterModel(m.layerId, "pts");
    expect(declaredModel).not.toBeNull();
    expect(declaredModel?.dimensions[0]).toMatchObject({
      kind: "range",
      field: "score",
    });

    m.renderHexagons = vi.fn(() => {});
    m.setFilter(USER_RANGE);
    expect(m.layerApi.getFilterValue(m.layerId, "pts")).toEqual(USER_RANGE);
    expect(m.layerApi.getFilterSlot(m.layerId, "pts")?.intentOwned).toBe(true);

    // A Clear/Reset deletes intent and the declaration seeds again.
    m.setFilter(undefined);
    expect(m.layerApi.getFilterValue(m.layerId, "pts")).toEqual(RANGE);
    expect(m.layerApi.getFilterSlot(m.layerId, "pts")?.intentOwned).toBe(false);

    // Revalidate clamps the stored range to the fresh snapshot extent.
    m.setFilter(USER_RANGE);
    m.cache.snapshot = snapshot({ score: [0, 25] });
    expect(m.revalidateFilter()).toBe(true);
    expect(m.layerApi.getFilterValue(m.layerId, "pts")).toEqual({
      kind: "atom",
      field: "score",
      op: "between",
      range: [20, 25],
    });

    // Disposer unregisters only the host; the slot value remains for a re-add.
    m.unregisterFilterHosts();
    expect(m.layerApi.getFilterModel(m.layerId, "pts")).toBeNull();
    expect(m.layerApi.getFilterSlot(m.layerId, "pts")).not.toBeNull();
    expect(m.layerApi.getFilterValue(m.layerId, "pts")).toMatchObject({
      range: [20, 25],
    });
  });
});
