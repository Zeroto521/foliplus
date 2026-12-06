// Unit tests for HeatmapControl/extract — the extract mixin methods.
import { loadGeometry, makeManager, stubPointLayers } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractMarkerFields } from "#core/layer/index.js";
import * as CONST from "#control/HeatmapControl/const.js";

// The shared window.L stub is installed once by setup.ts. Capture it before
// any test replaces the property, then restore the property (not the mock
// implementation) after every test: a leftover bounds stub makes an empty
// heatmap look like it has a valid extent.
const BASE_LAT_LNG_BOUNDS = window.L.latLngBounds;

afterEach(() => {
  window.L.latLngBounds = BASE_LAT_LNG_BOUNDS;
  vi.restoreAllMocks();
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("getPointValue", () => {
  let m: any;

  beforeEach(() => {
    m = makeManager();
  });

  it("returns 1 when agg is COUNT", () => {
    m.agg = CONST.AGG.COUNT;
    expect(m.getPointValue({})).toBe(1);
  });

  it("returns 1 as fallback for missing field", () => {
    m.agg = CONST.AGG.SUM;
    m.field = "nonexistent";
    expect(m.getPointValue({})).toBe(1);
  });
});

describe("getPointValue — additional gaps", () => {
  it("falls back to 1 when field is empty", () => {
    const m = makeManager();
    m.agg = CONST.AGG.SUM;
    m.field = "";
    expect(m.getPointValue({ value: 42 })).toBe(1);
  });

  it("uses field when it is set", () => {
    const m = makeManager();
    m.agg = CONST.AGG.SUM;
    m.field = "options.value";
    expect(m.getPointValue({ options: { value: 99 } })).toBe(99);
  });

  it("warns on value fallback (once per render)", () => {
    const m = makeManager();
    m.agg = CONST.AGG.SUM;
    m.field = "bad_field";
    m.valueFallbackWarned = false;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(m.getPointValue({})).toBe(1);
    expect(m.valueFallbackWarned).toBe(true);
    expect(m.getPointValue({})).toBe(1); // no additional warn
    warnSpy.mockRestore();
  });
});

describe("scanMapLayers", () => {
  it("extracts point layers from LayerAPI", () => {
    const m = makeManager();
    const info = { id: "layer1", name: "Points", extent: [] };
    stubPointLayers([info]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { id: "p1", marker: { feature: { properties: { price: 1 } } } },
    ]);
    m.scanMapLayers();
    expect(m.pointLayers).toHaveLength(1);
    expect(m.pointLayers[0].id).toBe("layer1");
  });

  it("keeps an empty source list on a lightweight API without view()", () => {
    const m = makeManager();
    stubPointLayers([{ id: "layer1", name: "Points" }]);
    (window.map.foliplus!.LayerAPI as any).view = undefined;

    m.scanMapLayers();

    expect(m.pointLayers).toEqual([]);
    expect(m.viewVersion).toBe(0);
  });

  it("treats a missing getLayer lookup as no source", () => {
    const m = makeManager();
    stubPointLayers([{ id: "layer1", name: "Points" }]);
    (window.map.foliplus!.LayerAPI as any).getLayer = undefined;

    m.scanMapLayers();

    expect(m.pointLayers).toEqual([]);
  });

  it("falls back to the View row name when the layer lookup has none", () => {
    const m = makeManager();
    stubPointLayers([{ id: "layer1", name: "Row name" }]);
    (window.map.foliplus!.LayerAPI as any).getLayer = vi.fn((id: string) => ({
      id,
      name: null,
      kind: "vector",
      role: "overlay",
      parentKey: null,
      path: [],
    }));
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]);

    m.scanMapLayers();

    expect(m.pointLayers[0].name).toBe("Row name");
  });

  it("deduplicates point layers by id", () => {
    const m = makeManager();
    stubPointLayers([
      { id: "dup", name: "A", extent: [] },
      { id: "dup", name: "B", extent: [] },
    ]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [{ marker: {} }]);
    m.scanMapLayers();
    expect(m.pointLayers).toHaveLength(1);
  });

  it("skips layers with no extractable points", () => {
    const m = makeManager();
    stubPointLayers([{ id: "empty", name: "Empty", extent: [] }]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => []);
    m.scanMapLayers();
    expect(m.pointLayers).toHaveLength(0);
  });

  it("keeps a source the public visibility verdict hides", () => {
    // LayerControl visibility only controls the map draw; the heatmap has its
    // own layer selection, so a hidden point layer is still a source.
    const m = makeManager();
    stubPointLayers([
      { id: "hidden", name: "Hidden", visible: false },
      { id: "shown", name: "Shown" },
    ]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]);
    m.scanMapLayers();
    expect(m.pointLayers.map(info => info.id)).toEqual(["hidden", "shown"]);
  });

  it("skips a source kind that has no feature tree", () => {
    const m = makeManager();
    stubPointLayers([
      { id: "tile", name: "Tile", kind: "tile" },
      { id: "vector", name: "Points" },
    ]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]);
    m.scanMapLayers();
    expect(m.pointLayers.map(info => info.id)).toEqual(["vector"]);
  });

  it("keeps the published View order and seeds the view version", () => {
    const m = makeManager();
    stubPointLayers([
      { id: "b", name: "B" },
      { id: "a", name: "A" },
    ]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]);
    m.scanMapLayers();
    expect(m.pointLayers.map(info => info.id)).toEqual(["b", "a"]);
    expect(m.viewVersion).toBe(1);
  });

  it("retains point coordinates, not a Leaflet layer handle", () => {
    const m = makeManager();
    stubPointLayers([{ id: "pts", name: "Points" }]);
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 26.08, lng: 119.3, marker: {} },
      { lat: Number.NaN, lng: 119.4, marker: {} },
    ]);
    m.scanMapLayers();
    expect(m.pointLayers[0].extent).toEqual([{ lat: 26.08, lng: 119.3 }]);
    expect(m.pointLayers[0]).not.toHaveProperty("layer");
  });
});

describe("getSelectedPoints", () => {
  it("returns cached points when key matches", () => {
    const m = makeManager();
    m.selectedLayerId = "layer1";
    m.cachedPoints = { key: "layer1|count|", pts: [{ lat: 1 }] } as any;
    const pts = m.getSelectedPoints();
    expect(pts).toHaveLength(1);
  });

  it("returns empty when no layer selected", () => {
    const m = makeManager();
    m.selectedLayerId = null;
    expect(m.getSelectedPoints()).toEqual([]);
  });

  it("returns empty when layer not found in pointLayers", () => {
    const m = makeManager();
    m.selectedLayerId = "missing";
    m.pointLayers = [{ id: "other", name: "O", extent: [], count: 1 }];
    expect(m.getSelectedPoints()).toEqual([]);
  });

  it("extracts points from LayerAPI and caches them", () => {
    const m = makeManager();
    m.selectedLayerId = "layer1";
    m.pointLayers = [{ id: "layer1", name: "P", extent: [], count: 2 }];
    m.agg = CONST.AGG.COUNT;
    window.map.foliplus.LayerAPI.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
      { lat: 3, lng: 4, marker: {} },
    ]);
    const pts = m.getSelectedPoints();
    expect(pts).toHaveLength(2);
    expect(m.cachedPoints).toBeDefined();
    expect(m.cachedPoints!.key).toContain("layer1");
  });
});

describe("computeBounds", () => {
  beforeEach(() => {
    window.L.latLngBounds = vi.fn(() => ({
      getNorth: () => 0,
      getSouth: () => 0,
      getEast: () => 0,
      getWest: () => 0,
      isValid: () => true,
      contains: () => true,
      getCenter: () => ({ lat: 0, lng: 0 }),
      extend: vi.fn(),
    }));
  });
  it("uses the pointLayers bounds when cachedFeatures is null", () => {
    const m = makeManager();
    m.cachedFeatures = null;
    m.pointLayers = [
      {
        id: "p1",
        name: "P1",
        extent: [{ lat: 26.08, lng: 119.3 }],
        count: 1,
      },
    ];
    const bounds = m.computeBounds();
    expect(bounds).not.toBeNull();
  });

  it("uses the ring coordinates when a feature has a ring", () => {
    const m = makeManager();
    m.cachedFeatures = [
      {
        properties: { centroid: [0, 0] },
        geometry: loadGeometry("common", "polygon_unit_square_1"),
      },
    ] as never;
    const bounds = m.computeBounds();
    expect(bounds).not.toBeNull();
  });

  it("falls back to centroid when a feature has no ring", () => {
    const m = makeManager();
    m.cachedFeatures = [
      {
        properties: { centroid: [0, 0] },
        geometry: { coordinates: [] },
      },
    ] as never;
    const bounds = m.computeBounds();
    expect(bounds).not.toBeNull();
  });

  it("skips a feature with no centroid and no ring", () => {
    const m = makeManager();
    m.cachedFeatures = [
      {
        properties: { centroid: null },
        geometry: { coordinates: [] },
      },
    ] as never;
    m.computeBounds();
  });

  it("skips a pointLayer without source coordinates", () => {
    const m = makeManager();
    m.cachedFeatures = null;
    m.pointLayers = [
      {
        id: "p1",
        name: "P1",
        extent: [] as never,
        count: 1,
      },
    ];
    m.computeBounds();
  });

  it("skips non-finite source coordinates", () => {
    const m = makeManager();
    m.cachedFeatures = null;
    m.pointLayers = [
      {
        id: "p1",
        name: "P1",
        extent: [{ lat: Number.NaN, lng: 119.3 }],
        count: 1,
      },
    ];
    m.computeBounds();
  });

  it("returns null when the accumulated bounds are invalid", () => {
    const m = makeManager();
    window.L.latLngBounds = vi.fn(() => ({
      getNorth: () => 0,
      getSouth: () => 0,
      getEast: () => 0,
      getWest: () => 0,
      isValid: () => false,
      contains: () => true,
      getCenter: () => ({ lat: 0, lng: 0 }),
      extend: vi.fn(),
    }));
    m.cachedFeatures = null;
    m.pointLayers = [];
    expect(m.computeBounds()).toBeNull();
  });
});

describe("getBounds callback", () => {
  it("returns computeBounds result via createCanvas options", () => {
    // Self-contained setup: an empty heatmap has no extent only when the
    // bounds factory reports invalid. Installing it here keeps this test from
    // depending on a stub leaked by the previous describe.
    window.L.latLngBounds = vi.fn(() => ({
      getNorth: () => 0,
      getSouth: () => 0,
      getEast: () => 0,
      getWest: () => 0,
      isValid: () => false,
      contains: () => true,
      getCenter: () => ({ lat: 0, lng: 0 }),
      extend: vi.fn(),
    }));
    makeManager();
    const opts = window.map.foliplus.LayerAPI.createCanvas.mock.calls[0][0] as {
      getBounds: () => unknown;
    };
    expect(opts.getBounds()).toBeNull();
  });
});

describe("declared starting layer/field (Python layer=/field=)", () => {
  type WarnSpyable = { log: { warn: (...args: unknown[]) => void } };
  const spyWarn = (m: unknown) =>
    vi.spyOn((m as WarnSpyable).log, "warn").mockImplementation(() => {});

  it("resolves the declared layer name against the scanned point layers", () => {
    const m = makeManager({ layer: "Facility Points" });
    m.pointLayers = [{ id: "p1", name: "Facility Points", extent: [], count: 1 }];
    expect(m.resolveDeclaredLayer()).toBe("p1");
  });

  it("ignores the declaration once a persisted record consumed the guard", () => {
    const m = makeManager({ layer: "Facility Points" });
    m.pointLayers = [{ id: "p1", name: "Facility Points", extent: [], count: 1 }];
    // applySavedConfig sets this for ANY stored record — including one where
    // the user explicitly cleared the selection.
    m.hasScanned = true;
    expect(m.resolveDeclaredLayer()).toBeNull();
  });

  it("warns once when the declared layer is not a point layer", () => {
    const m = makeManager({ layer: "Missing" });
    const warn = spyWarn(m);
    m.pointLayers = [{ id: "p1", name: "Other", extent: [], count: 1 }];
    expect(m.resolveDeclaredLayer()).toBeNull();
    expect(m.resolveDeclaredLayer()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("declared layer not found");
  });

  it("resolves the declared field only when the layer offers it", () => {
    const m = makeManager({ field: "score" });
    expect(m.setAvailableFields(["count", "score"])).toBe("score");
    // Not offered: the declaration is not re-pointed at another column - the
    // first numeric field is only the display fallback, and the declaration
    // never lands in the user's field.
    expect(m.setAvailableFields(["count"])).toBe("count");
    expect(m.field).toBe("");
  });

  it("warns once when the declared field is not offered", () => {
    const m = makeManager({ field: "score" });
    const warn = spyWarn(m);
    expect(m.setAvailableFields(["count"])).toBe("count");
    expect(m.setAvailableFields(["count"])).toBe("count");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("declared field not found");
  });

  it("keeps the guard closed on Reset so Clear is not undone in-session", () => {
    const m = makeManager({ layer: "Facility Points" });
    m.pointLayers = [{ id: "p1", name: "Facility Points", extent: [], count: 1 }];
    // A record consumed the guard...
    m.hasScanned = true;
    expect(m.resolveDeclaredLayer()).toBeNull();
    // ...and Reset (the Clear path) deletes that record. The declaration must
    // NOT re-apply in the same session: the rebuild after Clear would
    // re-select the declared layer and redraw it, making Clear look dead. A
    // fresh session (no record) is what applies the starting declaration.
    m.resetState({} as never);
    expect(m.hasScanned).toBe(true);
    expect(m.resolveDeclaredLayer()).toBeNull();
  });

  it("treats a non-string declaration as absent instead of matching it", () => {
    // CONFIG is a JSON bridge, but a hand-written CONFIG (or an older bundle)
    // must not make the scan compare against a non-string name.
    const m = makeManager({ layer: 3, field: {} });
    m.pointLayers = [{ id: "p1", name: "3", extent: [], count: 1 }];
    expect(m.resolveDeclaredLayer()).toBeNull();
    // No declaration to match: the resolver answers with the offered field.
    expect(m.setAvailableFields(["3"])).toBe("3");
  });
});

describe("effective aggregation field - the auto default never becomes a record", () => {
  it("prefers the user's pick, then the declaration, then the first field", () => {
    const declared = makeManager({ field: "score" });
    declared.field = "count";
    expect(declared.setAvailableFields(["count", "score"])).toBe("count");

    declared.field = "";
    expect(declared.setAvailableFields(["count", "score"])).toBe("score");

    const guessed = makeManager();
    expect(guessed.setAvailableFields(["temp", "rain"])).toBe("temp");
  });

  it("keeps a stored pick the data no longer offers, and restores it with the data", () => {
    const m = makeManager();
    m.field = "rain";
    // The pick was written in an earlier session: that record is the intent.
    m.saveConfig();
    m.flush();
    expect(m.loadSavedConfig()?.field).toBe("rain");

    // The new data has no rain column: the display falls back, the pick stays.
    expect(m.setAvailableFields(["temp", "wind"])).toBe("temp");
    expect(m.field).toBe("rain");
    // A later write must not replace the intent with the displayed fallback.
    m.saveConfig();
    m.flush();
    expect(m.loadSavedConfig()?.field).toBe("rain");

    // The column comes back: the user's pick is in force again, untouched.
    expect(m.setAvailableFields(["temp", "rain"])).toBe("rain");
  });

  it("never persists the guess: a scan-only manager saves no field", () => {
    const m = makeManager();
    expect(m.setAvailableFields(["temp", "rain"])).toBe("temp");
    m.saveConfig();
    m.flush();
    expect(m.loadSavedConfig()?.field).toBeUndefined();
  });

  it("resolves once per field list, not once per feature", () => {
    const m = makeManager();
    const resolve = vi.spyOn(m, "resolveEffectiveField");
    m.setAvailableFields(["count", "score"]);
    const afterScan = resolve.mock.calls.length;
    m.agg = CONST.AGG.SUM;

    // 100 per-feature reads (the real path is 20k) must all hit the cache.
    for (let i = 0; i < 100; i++) m.getPointValue({ count: 7 });
    expect(resolve.mock.calls.length).toBe(afterScan);
  });

  it("invalidates on a persistence write so the user's new pick takes effect", () => {
    const m = makeManager();
    m.agg = CONST.AGG.SUM;
    m.setAvailableFields(["count", "options.value"]);
    expect(m.effectiveField()).toBe("count");
    expect(m.getPointValue({ options: { value: 3 } })).toBe(1);

    m.field = "options.value";
    m.saveConfig();
    expect(m.effectiveField()).toBe("options.value");
    expect(m.getPointValue({ options: { value: 3 } })).toBe(3);
  });

  it("Reset returns the field to the declaration (or empty)", () => {
    const m = makeManager({ field: "score" });
    m.field = "count";
    expect(m.setAvailableFields(["count", "score"])).toBe("count");

    m.resetState({} as never);

    // The pick is gone and the scan belongs to the departed selection, so the
    // declaration is the starting state again - no record, no stale guess.
    expect(m.field).toBe("");
    expect(m.effectiveField()).toBe("score");
  });
});

describe("extractMarkerFields", () => {
  it("resolves value, options.value, and properties fields", () => {
    const marker1 = { value: 42, options: {}, feature: { properties: {} } } as any;
    expect(extractMarkerFields(marker1)).toEqual({ value: 42 });

    const marker2 = { options: { value: 99 }, feature: { properties: {} } } as any;
    expect(extractMarkerFields(marker2)).toEqual({ value: 99 });

    const marker3 = {
      options: {},
      feature: { properties: { temperature: 36.5, status: "ok" } },
    } as any;
    expect(extractMarkerFields(marker3)).toEqual({ temperature: 36.5 });
  });

  it("skips a properties key the contract already holds", () => {
    const marker = {
      value: 42,
      options: {},
      feature: { properties: { value: 7, other: 3 } },
    } as any;
    expect(extractMarkerFields(marker)).toEqual({ value: 42, other: 3 });
  });
});
