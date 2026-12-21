// Unit tests for HeatmapControl/manager — the manager assembly layer and cross-mixin integration.
import { initFixture, trackMembership } from "../../LayerControl/ui/fixture.js";
import {
  FakeGroup,
  SCAN_DEBOUNCE,
  fsSize,
  installHeatmapGlobals,
  makeManager,
  makeManagerOn,
  makeMarker,
  setupWithPoints,
} from "../fixture.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, SettledOperation } from "#core/event/index.js";
import {
  layerControlOf,
  registerLayerControl,
  unregisterLayerControl,
} from "#core/layer/index.js";
import { BORDER_WEIGHT } from "#ui/index.js";
import * as CONST from "#control/HeatmapControl/const.js";
import { HeatmapManager } from "#control/HeatmapControl/manager/index.js";
import { stateMethods } from "#control/HeatmapControl/manager/state.js";
import { canvasMethods } from "#control/HeatmapControl/render/canvas.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";
import { lifecycleMethods } from "#control/HeatmapControl/render/lifecycle.js";
import { extractMethods } from "#control/HeatmapControl/scan/extract.js";
import { filterMethods } from "#control/HeatmapControl/scan/filter.js";
import type { LayerController } from "#control/LayerControl/controller.js";

describe("HeatmapManager — style delegation", () => {
  function getCanvasOpts() {
    const createCanvas = (
      window.map.foliplus!.LayerAPI as unknown as {
        createCanvas: ReturnType<typeof vi.fn>;
      }
    ).createCanvas;
    return createCanvas.mock.calls[0][0] as {
      styleProvider?: () => Record<string, unknown>;
      styleApply?: (patch: {
        label?: Record<string, unknown>;
        border?: Record<string, unknown>;
      }) => void;
      styleDefaultsProvider?: () => Record<string, unknown>;
      folder?: string | null;
    };
  }

  it("createCanvas receives styleProvider and styleApply (no field)", () => {
    makeManager();
    const opts = getCanvasOpts();
    expect(typeof opts.styleProvider).toBe("function");
    expect(typeof opts.styleApply).toBe("function");
    // Aggregation field is data config — not delegated into the style drawer.
    expect((opts as any).fieldOptions).toBeUndefined();
  });

  it("styleProvider returns the live labelShow, color, size and format values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();
    expect(opts.styleProvider!()).toEqual({
      labelShow: true,
      labelColor: "#ffffff",
      labelSize: 11,
      labelFormat: "auto",
      borderWeight: 1.5,
      borderColor: "#333333",
    });

    m.labelShow = false;
    m.labelColor = "#ff0000";
    m.labelSize = 16;
    m.labelFormat = "comma";
    expect(opts.styleProvider!()).toEqual({
      labelShow: false,
      labelColor: "#ff0000",
      labelSize: 16,
      labelFormat: "comma",
      borderWeight: 1.5,
      borderColor: "#333333",
    });
  });

  it("constructs with empty field when CONFIG.field is absent", () => {
    delete (window.CONFIG as Record<string, unknown>).field;
    const m = makeManager();
    expect(m.field).toBe("");
  });

  it("labelShow styleApply patch flips state, re-renders and persists", () => {
    const m = makeManager();
    const renderSpy = vi.spyOn(m, "renderHexagons");
    const saveSpy = vi.spyOn(m, "saveConfig");
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { show: false } });

    expect(m.labelShow).toBe(false);
    expect(renderSpy).toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalled();
  });

  it("labelShow styleApply patch touches the layer and leaves the announcement to the funnel", () => {
    const m = makeManager();
    // makeManager builds a bare map stub; the styleApply patch reaches LayerAPI through
    // this.map.foliplus (makeCtrl wires the same object).
    (m.map as unknown as { foliplus: unknown }).foliplus = window.map.foliplus;
    const touchLayer = window.map.foliplus.LayerAPI.touchLayer;
    const emitSpy = vi.spyOn(m.events, "publish");
    const opts = getCanvasOpts();

    expect(opts.styleApply!({ label: { show: true } })).toBe(true);

    expect(touchLayer).toHaveBeenCalledWith(m.layerId);
    // LayerAPI.setLabel wraps this hook in core/layer/runtime/styleCommit; the
    // component must not publish a second LAYER_STYLE_CHANGED.
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("labelFormat styleApply patch touches the layer and leaves the announcement to the funnel", () => {
    const m = makeManager();
    (m.map as unknown as { foliplus: unknown }).foliplus = window.map.foliplus;
    const touchLayer = window.map.foliplus.LayerAPI.touchLayer;
    const emitSpy = vi.spyOn(m.events, "publish");
    const opts = getCanvasOpts();

    expect(opts.styleApply!({ label: { format: "comma" } })).toBe(true);

    expect(touchLayer).toHaveBeenCalledWith(m.layerId);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("styleDefaultsProvider returns the Python CONFIG snapshot for the drawer Reset", () => {
    const m = makeManager();
    const opts = getCanvasOpts() as {
      styleDefaultsProvider?: () => Record<string, unknown>;
    };
    expect(typeof opts.styleDefaultsProvider).toBe("function");
    expect(opts.styleDefaultsProvider!()).toEqual({
      labelShow: true,
      labelColor: "#ffffff",
      labelSize: 11,
      labelFormat: "auto",
      borderWeight: 1.5,
      borderColor: "#333333",
    });

    // Runtime toggles must not leak into the Reset snapshot.
    m.labelShow = false;
    m.labelColor = "#00ff00";
    m.labelSize = 20;
    m.labelFormat = "comma";
    expect(opts.styleDefaultsProvider!()).toEqual({
      labelShow: true,
      labelColor: "#ffffff",
      labelSize: 11,
      labelFormat: "auto",
      borderWeight: 1.5,
      borderColor: "#333333",
    });
  });

  it("labelColor and labelSize setters update state, clear the style cache and persist", () => {
    const m = makeManager();
    const redrawSpy = vi.spyOn(m, "redrawHeatmap");
    const saveSpy = vi.spyOn(m, "saveConfig");
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { color: "#00ff00" } });
    expect(m.labelColor).toBe("#00ff00");
    expect(m.cache.labelStyle).toBeNull();

    opts.styleApply!({ label: { size: 18 } });
    expect(m.labelSize).toBe(18);
    expect(redrawSpy).toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalled();
  });

  it("labelSize styleApply patch clamps out-of-range values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { size: 99 } });
    expect(m.labelSize).toBe(CONST.LABEL.SIZE_MAX);

    opts.styleApply!({ label: { size: 1 } });
    expect(m.labelSize).toBe(CONST.LABEL.SIZE_MIN);
  });

  it("labelColor styleApply patch ignores non-string values and normalizes #rgb", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { color: 42 } });
    expect(m.labelColor).toBe("#ffffff");

    opts.styleApply!({ label: { color: "#abc" } });
    expect(m.labelColor).toBe("#aabbcc");
  });

  it("labelSize styleApply patch ignores NaN and non-number values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { size: Number.NaN } });
    expect(m.labelSize).toBe(11);

    opts.styleApply!({ label: { size: "18" as unknown as number } });
    expect(m.labelSize).toBe(11);
  });

  it("labelColor and labelSize setters work without a bound panel", () => {
    const m = makeManager();
    // ui is null — the setters own state only; panels refresh via
    // LAYER_STYLE_CHANGED, so no panel sync happens here.
    expect(() => {
      getCanvasOpts().styleApply!({ label: { color: "#00ff00" } });
      getCanvasOpts().styleApply!({ label: { size: 20 } });
    }).not.toThrow();
    expect(m.labelColor).toBe("#00ff00");
    expect(m.labelSize).toBe(20);
  });

  it("labelFormat styleApply patch updates state, redraws labels and persists", () => {
    const m = makeManager();
    const redrawSpy = vi.spyOn(m, "redrawHeatmap");
    const saveSpy = vi.spyOn(m, "saveConfig");
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { format: "comma" } });

    expect(m.labelFormat).toBe("comma");
    expect(redrawSpy).toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalled();
  });

  it("labelFormat styleApply patch falls back to auto for non-string values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ label: { format: 42 } });

    expect(m.labelFormat).toBe("auto");
  });

  it("labelFormat seeds from CONFIG.label_format", () => {
    const m = makeManager({ label_format: "percent" });
    expect(m.labelFormat).toBe("percent");
  });

  it("labelFormat reads the declared CONFIG field directly (contract)", () => {
    const m = makeManager({ label_format: "decimal" });
    expect(m.labelFormat).toBe("decimal");
  });

  it("labelShow defaults to true when CONFIG omits label_show", () => {
    // Python serializes label_show=True by default; a missing key must not
    // silently flip labels off — the same `!== false` rule MeasureControl uses.
    const m = makeManager({ label_show: undefined });
    const opts = getCanvasOpts() as {
      styleDefaultsProvider?: () => Record<string, unknown>;
    };

    expect(m.labelShow).toBe(true);
    expect(opts.styleDefaultsProvider!().labelShow).toBe(true);
  });

  it("borderWeight reads the declared CONFIG field directly (contract)", () => {
    const m = makeManager({ border_weight: 2.5 });
    expect(m.borderWeight).toBe(2.5);
  });

  it("borderWeight styleApply patch updates state, re-renders and persists", () => {
    const m = makeManager();
    const redrawSpy = vi.spyOn(m, "redrawHeatmap");
    const saveSpy = vi.spyOn(m, "saveConfig");
    const opts = getCanvasOpts();

    opts.styleApply!({ border: { weight: 3 } });

    expect(m.borderWeight).toBe(3);
    expect(redrawSpy).toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalled();
  });

  it("borderWeight styleApply patch clamps out-of-range values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ border: { weight: 99 } });
    expect(m.borderWeight).toBe(BORDER_WEIGHT.MAX);

    opts.styleApply!({ border: { weight: -5 } });
    expect(m.borderWeight).toBe(BORDER_WEIGHT.MIN);
  });

  it("borderWeight styleApply patch ignores NaN and non-number values", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ border: { weight: Number.NaN } });
    expect(m.borderWeight).toBe(1.5);

    opts.styleApply!({ border: { weight: "3" as unknown as number } });
    expect(m.borderWeight).toBe(1.5);
  });

  it("borderWeight styleApply patch touches the layer and leaves the announcement to the funnel", () => {
    const m = makeManager();
    (m.map as unknown as { foliplus: unknown }).foliplus = window.map.foliplus;
    const touchLayer = window.map.foliplus.LayerAPI.touchLayer;
    const emitSpy = vi.spyOn(m.events, "publish");
    const opts = getCanvasOpts();

    expect(opts.styleApply!({ border: { weight: 2.5 } })).toBe(true);

    expect(touchLayer).toHaveBeenCalledWith(m.layerId);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("borderColor styleApply patch updates state, re-renders and persists", () => {
    const m = makeManager();
    const redrawSpy = vi.spyOn(m, "redrawHeatmap");
    const saveSpy = vi.spyOn(m, "saveConfig");
    const opts = getCanvasOpts();

    opts.styleApply!({ border: { color: "#abcdef" } });

    expect(m.borderColor).toBe("#abcdef");
    expect(redrawSpy).toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalled();
  });

  it("borderColor styleApply patch ignores non-string values and normalizes #rgb", () => {
    const m = makeManager();
    const opts = getCanvasOpts();

    opts.styleApply!({ border: { color: 42 } });
    expect(m.borderColor).toBe("#333333");

    opts.styleApply!({ border: { color: "#abc" } });
    expect(m.borderColor).toBe("#aabbcc");
  });

  it("borderColor styleApply patch touches the layer and leaves the announcement to the funnel", () => {
    const m = makeManager();
    (m.map as unknown as { foliplus: unknown }).foliplus = window.map.foliplus;
    const touchLayer = window.map.foliplus.LayerAPI.touchLayer;
    const emitSpy = vi.spyOn(m.events, "publish");
    const opts = getCanvasOpts();

    expect(opts.styleApply!({ border: { color: "#00ff00" } })).toBe(true);

    expect(touchLayer).toHaveBeenCalledWith(m.layerId);
    expect(emitSpy).not.toHaveBeenCalled();
  });
});

describe("constructor — CONTRACT fields", () => {
  it("reads the declared CONFIG fields directly (no library default)", () => {
    // agg/color_scheme/method/num_classes/border_color/label_color/label_size
    // are CONTRACT fields (the Python layer writes them). The manager copies
    // them verbatim; an undefined value passes through instead of silently
    // swapping in a library default that the page did not declare.
    const m = makeManager({
      agg: "sum",
      color_scheme: "Blues",
      method: "quantile",
      num_classes: 5,
      border_color: "#123456",
      label_color: "#abcdef",
      label_size: 13,
    });
    expect(m.agg).toBe("sum");
    expect(m.scheme).toBe("Blues");
    expect(m.method).toBe("quantile");
    expect(m.numClasses).toBe(5);
    expect(m.borderColor).toBe("#123456");
    expect(m.labelColor).toBe("#abcdef");
    expect(m.labelSize).toBe(13);
  });
});

describe("featureCountProvider", () => {
  it("returns 0 when cachedFeatures is null", () => {
    makeManager();
    const opts = window.map.foliplus.LayerAPI.createCanvas.mock.calls[0][0];
    expect(opts.featureCountProvider()).toBe(0);
  });

  it("returns the filtered feature count when cachedFeatures is set", () => {
    const m = makeManager();
    // cachedFeatures is the drawn (post-filter) set: the Attributes panel and
    // the row therefore report the kept features, while the unfiltered cell
    // total lives only in getFilterModel / the filter panel's Result.
    m.cache.features = [{}, {}, {}] as any;
    const opts = window.map.foliplus.LayerAPI.createCanvas.mock.calls[0][0];
    expect(opts.featureCountProvider()).toBe(3);
  });
});

describe("NO_OP_ENV T fallback", () => {
  it("returns prefixed key when env is not provided", () => {
    // This test constructs the manager without an env, so it still needs the
    // shared LayerAPI stub that makeManager() installs for the other tests.
    // Install it here instead of relying on a previous test having run first.
    installHeatmapGlobals();
    const map = {
      getContainer: vi.fn(() => {
        const c = document.createElement("div");
        c.id = "heatmap-noop-map";
        return c;
      }),
      getBounds: vi.fn(),
      getZoom: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      foliplus: window.map.foliplus,
    };
    const m = new HeatmapManager(map);
    m.init();
    expect(m.T("title")).toBe("HeatmapControl.title");
  });
});

describe("HeatmapControl source content signal (LayerAPI integration)", () => {
  let ctrl: LayerController;
  let map: any;
  let mgr: HeatmapManager;
  let src: ReturnType<LayerController["createLayers"]>;
  let filterSpy: ReturnType<typeof vi.fn<(payload: { id: string }) => void>>;
  let originalFoliplus: (typeof window.map)["foliplus"];

  /** Flush both debounces the manager uses for layer/content changes. */
  const flushScans = () => vi.advanceTimersByTime(SCAN_DEBOUNCE + 50);

  beforeEach(() => {
    vi.restoreAllMocks();
    const fixture = initFixture();
    ctrl = fixture.manager;
    map = fixture.map;
    trackMembership(map);

    // The factory creates its groups through L.layerGroup — give it a real
    // one so addLayer/removeLayer/clearLayers actually move children.
    window.L.layerGroup = vi.fn(() => new FakeGroup()) as any;

    mgr = makeManagerOn(map);
    // One hex cell per marker: the fixture stub returns a constant cell, but
    // these assertions are about the owner-unit counts (cells kept / total),
    // so distinct cells keep the mapping to the old point totals legible.
    (globalThis.h3 as any).latLngToCell = vi.fn(
      (lat: number, lng: number) => `${lat}:${lng}`,
    );
    // HeatmapManager reads the LayerAPI through the free `map` global
    // (window.map) in getSelectedPoints / publishCount. Point it at the real
    // controller mounted on the fixture map, and put the previous value back
    // at teardown so a shuffled later test still sees the stub LayerAPI.
    originalFoliplus = window.map.foliplus;
    window.map.foliplus = map.foliplus;
    // The render path reads the free `map` global and the owner table is keyed
    // by that map object, so register the fixture's control on it.
    registerLayerControl(window.map, map.foliplus!.LayerAPI!);
    vi.spyOn(mgr, "redrawHeatmap").mockImplementation(() => {});

    vi.useFakeTimers();
    src = ctrl.createLayers({
      id: "src",
      name: "Source",
      panes: [{ name: "srcPane" }],
    });
    filterSpy = vi.fn<(payload: { id: string }) => void>();
    mgr.events.on(EVENTS.LAYER_FILTER_CHANGED, filterSpy);
  });

  afterEach(() => {
    mgr?.onSourceContentChange?.cancel?.();
    mgr?.onLayerChange?.cancel?.();
    ctrl?.debouncedEnforce?.cancel?.();
    const owner = layerControlOf(window.map);
    if (owner) unregisterLayerControl(window.map, owner);
    window.map.foliplus = originalFoliplus;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  /** Register the source with its initial points, flush the registration
   *  scan, then hand the manager the source row the production scan would
   *  have built (the fixture's source is a vector row, so the type filter
   *  drops it from `getLayersByType("point")`). */
  const selectSource = (values: number[]) => {
    const markers = values.map(makeMarker);
    markers.forEach(marker => src.addLayer(marker as unknown as L.Layer));
    flushScans();
    mgr.selectedLayerId = "src";
    mgr.pointLayers = [{ id: "src", name: "Source", extent: [], count: values.length }];
    return markers;
  };

  it("re-renders from a real addLayer and updates the panel model range", () => {
    const markers = selectSource([10, 30]);
    mgr.renderHexagons();
    expect(mgr.getFilterModel()!.dimensions[0]).toMatchObject({
      kind: "range",
      range: [10, 30],
    });

    // Move the content through the public API: the values now span [1, 5].
    // removeLayer keeps the row registered (only clearLayers retires it), so
    // this is a data update, not a source departure.
    markers.forEach(marker => src.removeLayer(marker as unknown as L.Layer));
    src.addLayer(makeMarker(1) as unknown as L.Layer);
    src.addLayer(makeMarker(5) as unknown as L.Layer);

    // The count signal drops the extraction caches synchronously, before the
    // debounced repaint — a panel read in between must not answer from the
    // retired snapshot.
    expect((mgr as any).cache.points).toBeNull();
    expect((mgr as any).cache.snapshot).toBeNull();

    flushScans();

    expect(mgr.getFilterModel()!.dimensions[0]).toMatchObject({
      kind: "range",
      range: [1, 5],
    });
    expect(mgr.getFilterModel()!.total).toBe(2);
  });

  it("a real content change clamps a committed filter and notifies once", () => {
    const markers = selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.setFilter({
      kind: "atom",
      field: "value",
      op: "between",
      range: [10, 20],
    });
    expect(mgr.getFilterModel()!.filter).toBeDefined();
    filterSpy.mockClear();

    markers.forEach(marker => src.removeLayer(marker as unknown as L.Layer));
    src.addLayer(makeMarker(1) as unknown as L.Layer);
    src.addLayer(makeMarker(5) as unknown as L.Layer);
    flushScans();

    // [10, 20] cannot intersect [1, 5]: the stored band clamps to the only
    // still-valid point, and the one notification lands after the render.
    expect(mgr.getFilterModel()!.filter).toEqual({
      kind: "atom",
      field: "value",
      op: "between",
      range: [5, 5],
    });
    expect(filterSpy).toHaveBeenCalledTimes(1);
    expect(filterSpy).toHaveBeenCalledWith(
      { id: mgr.layerId },
      { origin: { kind: "programmatic", via: "self" }, revision: expect.any(Number) },
    );
  });

  it("notifies a content change even when the stored filter survives", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.setFilter({
      kind: "atom",
      field: "value",
      op: "between",
      range: [10, 20],
    });
    expect(mgr.getFilterModel()!.kept).toBe(1);
    filterSpy.mockClear();

    // An added point inside the committed band leaves [10, 20] valid and
    // unchanged, but `kept` moves 1 → 2. An open panel's live readout is
    // derived from that model, so the content signal owes a notification even
    // without a clamp.
    src.addLayer(makeMarker(15) as unknown as L.Layer);
    flushScans();

    const model = mgr.getFilterModel()!;
    expect(model.filter).toEqual({
      kind: "atom",
      field: "value",
      op: "between",
      range: [10, 20],
    });
    expect(model.kept).toBe(2);
    expect(filterSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps the unfiltered cell total when the filter keeps nothing", () => {
    selectSource([10, 20, 30]);
    mgr.renderHexagons();
    expect(mgr.getFilterModel()!.total).toBe(3);

    // [12, 18] is a valid band inside the extent that no point falls in: the
    // render paints nothing, but the row still reports its unfiltered cell
    // count — 0 of 0 would hide what the filter is narrowing.
    mgr.setFilter({
      kind: "atom",
      field: "value",
      op: "between",
      range: [12, 18],
    });
    const model = mgr.getFilterModel()!;
    expect(model.kept).toBe(0);
    expect(model.total).toBe(3);
    expect((mgr as any).cache.features).toBeNull();
    // (The Attributes panel and the row share featureCountProvider, which
    // counts this drawn set — that path is pinned in the featureCountProvider
    // describe; the unfiltered cell total only feeds the filter Result.)

    // The kept geometry survives the empty render: the next paint reuses the
    // same cell set (no h3 walk) and the total stays legible.
    const bins = (mgr as any).cache.bins;
    expect(bins.bins.size).toBe(3);
    mgr.renderHexagons();
    expect((mgr as any).cache.bins).toBe(bins);
    expect(mgr.getFilterModel()!.total).toBe(3);
  });

  it("a real removeLayer shrinks the snapshot and rebuilds the geometry cache", () => {
    const markers = selectSource([10, 20, 30]);
    mgr.renderHexagons();
    const binsBefore = (mgr as any).cache.bins;

    src.removeLayer(markers[1] as unknown as L.Layer);
    flushScans();

    const model = mgr.getFilterModel()!;
    expect(model.dimensions[0]).toMatchObject({ kind: "range", range: [10, 30] });
    expect(model.total).toBe(2);
    expect(model.kept).toBe(2);
    // Point identity moved, so the bin walk is redone for the new set.
    expect((mgr as any).cache.bins).not.toBe(binsBefore);
  });

  it("clearLayers on the selected source drops the selection, canvas and filter", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.setFilter({
      kind: "atom",
      field: "value",
      op: "between",
      range: [10, 20],
    });
    filterSpy.mockClear();

    src.clearLayers();
    flushScans();

    expect(mgr.selectedLayerId).toBeNull();
    expect(fsSize(mgr)).toBe(0);
    expect((mgr as any).cache.features).toBeNull();
    // Exactly one notification, whichever debounced pass revalidates first.
    expect(filterSpy).toHaveBeenCalledTimes(1);
  });

  it("ignores the count signal of its own output row (no self-trigger)", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    const cachedPoints = (mgr as any).cache.points;
    const renderSpy = vi.spyOn(mgr, "renderHexagons");

    // The manager publishes this event for its own row after every render;
    // consuming it would make each paint schedule another paint.
    mgr.events.publish(EVENTS.LAYER_CONTENT_CHANGED, { id: mgr.layerId });
    flushScans();

    expect(renderSpy).not.toHaveBeenCalled();
    expect((mgr as any).cache.points).toBe(cachedPoints);
  });

  it("drops a scheduled content repaint when the selection is gone", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();

    // A content signal schedules the debounced repaint; the selection is
    // cleared before the timer fires, so the callback must bail out instead of
    // rendering an owner that no longer exists.
    mgr.events.publish(EVENTS.LAYER_CONTENT_CHANGED, { id: "src" });
    mgr.selectedLayerId = null;
    expect(() => flushScans()).not.toThrow();
    // The count signal already dropped the caches; the cleared selection then
    // keeps the debounced callback from touching the canvas.
    expect((mgr as any).cache.points).toBeNull();
  });

  it("reads the host layerApi when no global map exists", () => {
    const markers = selectSource([10, 30]);
    mgr.renderHexagons();
    // Isolate the lifecycle decision: the render pipeline has its own tests,
    // and this case is about resolving the API without the folium global.
    const renderSpy = vi.spyOn(mgr, "renderHexagons").mockImplementation(() => {});
    const saved = (window as unknown as { map?: unknown }).map;
    const restore = (): void => {
      // Put back exactly what was there: assigning undefined would leave an
      // own `map` property behind when the global did not exist.
      if (saved === undefined) delete (window as unknown as { map?: unknown }).map;
      else (window as unknown as { map?: unknown }).map = saved;
    };
    try {
      // ESM/SSR-style host: the control is mounted without the folium global,
      // so the content signal must resolve its API from the host, not `map`.
      delete (window as unknown as { map?: unknown }).map;
      src.removeLayer(markers[0] as unknown as L.Layer);
      flushScans();
      expect(renderSpy).toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("reads the host layerApi, not an unrelated global map", () => {
    const markers = selectSource([10, 30]);
    mgr.renderHexagons();
    const renderSpy = vi.spyOn(mgr, "renderHexagons");
    const saved = (window as unknown as { map?: unknown }).map;
    const restore = (): void => {
      if (saved === undefined) delete (window as unknown as { map?: unknown }).map;
      else (window as unknown as { map?: unknown }).map = saved;
    };
    try {
      // A page with another Leaflet map under the common global name: its
      // registry does not carry this source, so reading it would skip the
      // repaint that the host's own API still owes.
      (window as unknown as { map?: unknown }).map = {
        foliplus: {
          LayerAPI: {
            LayerControlMounted: true,
            view: () => ({ rows: [], version: 0 }),
          },
        },
      };
      src.removeLayer(markers[0] as unknown as L.Layer);
      flushScans();
      expect(renderSpy).toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("keeps the snapshot when only the aggregation key changed", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    const snapshot = (mgr as any).cache.snapshot;

    // A field/aggregation switch invalidates the extracted points (the cache
    // key changes) but not the owner snapshot: the same source keeps the same
    // points/fields/ranges, so the snapshot must not be rebuilt.
    mgr.agg = "sum" as typeof mgr.agg;
    expect(mgr.getSelectedPoints()).toHaveLength(2);
    expect((mgr as any).cache.snapshot).toBe(snapshot);
    expect((mgr as any).cache.snapshotLayerId).toBe("src");
  });

  it("syncFilterField is a no-op without a selected source", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.selectedLayerId = null;

    expect(() => (mgr as any).syncFilterField()).not.toThrow();
    expect(fsSize(mgr)).toBe(0);
  });

  it("settles a caller-owned operation when the selection is cleared mid-write", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.selectedLayerId = null;

    // A wider write already owns the operation: renderHexagons must not
    // settle it, the caller raises after its whole fan-out.
    const op = new SettledOperation(mgr.events);
    expect(() => mgr.renderHexagons(op)).not.toThrow();
  });

  it("renders an empty canvas when the selection is cleared without an operation", () => {
    selectSource([10, 30]);
    mgr.renderHexagons();
    mgr.selectedLayerId = null;

    // No caller-owned operation: the local one is settled (and would raise)
    // inside renderHexagons.
    expect(() => mgr.renderHexagons()).not.toThrow();
    expect((mgr as any).cache.features).toBeNull();
  });
});

describe("HeatmapControl filter field follows the aggregation field", () => {
  let m: HeatmapManager;

  const points = [
    { lat: 26.08, lng: 119.3, value: 10, field: "b" },
    { lat: 26.09, lng: 119.31, value: 20, field: "a" },
    { lat: 26.1, lng: 119.32, value: 30, field: "a" },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    m = makeManager();
    setupWithPoints(m, points);
  });

  it("reads this.field, not numericFields[0]", () => {
    // numericFields order is ["b", "a"]; the aggregation field is "a".
    m.agg = "sum";
    m.field = "a";
    m.renderHexagons();
    const model = m.getFilterModel();
    expect(model).not.toBeNull();
    expect(model!.dimensions[0]).toMatchObject({ kind: "range", field: "a" });
    expect(model!.dimensions[0]).toMatchObject({ kind: "range", range: [20, 30] });
    expect(model!.total).toBe(3);
  });

  it("falls back to the first numeric field when this.field is empty", () => {
    // Marker values are exposed as the "value" field, which the snapshot
    // orders first — the default field is numericFields[0].
    m.field = "";
    const model = m.getFilterModel()!;
    expect(model.dimensions[0]).toMatchObject({ kind: "range", field: "value" });
    expect(model.dimensions[0]).toMatchObject({ kind: "range", range: [10, 30] });
  });

  it("syncFilterField drops a filter written for the previous field", () => {
    m.agg = "sum";
    m.field = "a";
    m.setFilter({ kind: "atom", field: "a", op: "between", range: [20, 25] });
    expect(fsSize(m)).toBe(1);
    m.field = "b";
    // The panel's field write saves the config, which is what drops the
    // memoised effective field — without it syncFilterField would still read
    // the previous field from the cache.
    m.saveConfig();
    m.syncFilterField();
    expect(fsSize(m)).toBe(0);
  });

  it("syncFilterField keeps a filter bound to the same field", () => {
    m.agg = "sum";
    m.field = "a";
    m.setFilter({ kind: "atom", field: "a", op: "between", range: [20, 25] });
    m.syncFilterField();
    expect(fsSize(m)).toBe(1);
  });
});

describe("HeatmapManager mixin split", () => {
  const MIXINS = {
    canvas: canvasMethods,
    extract: extractMethods,
    filter: filterMethods,
    init: initMethods,
    lifecycle: lifecycleMethods,
    state: stateMethods,
  };
  const prototype = HeatmapManager.prototype as unknown as Record<string, unknown>;

  it("installs every mixin method on the prototype", () => {
    const broken: string[] = [];
    for (const [module, methods] of Object.entries(MIXINS)) {
      for (const [name, fn] of Object.entries(methods)) {
        if (typeof fn !== "function") {
          broken.push(`${module}.${name} is not a function`);
        } else if (typeof prototype[name] !== "function") {
          broken.push(`${module}.${name} is not installed on HeatmapManager.prototype`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it("keeps every mixin module non-empty", () => {
    for (const [module, methods] of Object.entries(MIXINS)) {
      expect(Object.keys(methods).length, module).toBeGreaterThan(0);
    }
  });

  it("manager load/clear/flush read the owner handle directly", () => {
    const m = makeManager();
    const load = vi.spyOn(m.saved, "load");
    const clear = vi.spyOn(m.saved, "clear");
    const flush = vi.spyOn(m.saved, "flush");

    m.loadSavedConfig();
    m.clearSavedConfig();
    m.flush();

    expect(load).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });
});

// Contract pin: the prototype surface is the public manager contract. It must
// stay exactly this set; every entry is an explicit class method.
const MANAGER_SURFACE = [
  "aggregateData",
  "applySavedConfig",
  "bindMapEvents",
  "buildFeatures",
  "clearHeatmapCanvas",
  "clearLayerState",
  "clearSavedConfig",
  "collectFields",
  "computeBounds",
  "disposeFilterFrame",
  "disposePersistence",
  "drawHexagon",
  "drawHexLabel",
  "effectiveField",
  "ensureFilterHost",
  "flush",
  "flushFilterFrame",
  "getFilterModel",
  "getPointValue",
  "getSelectedPoints",
  "init",
  "initCaches",
  "initEventSubscriptions",
  "initFilterHost",
  "initOverlay",
  "initPersistence",
  "initStyleDelegation",
  "invalidateEffectiveField",
  "loadSavedConfig",
  "onExportFinished",
  "onExportStarted",
  "queueFilter",
  "redrawHeatmap",
  "renderFeatures",
  "renderHexagons",
  "resetState",
  "resolveDeclaredLayer",
  "resolveEffectiveField",
  "resolveLabelStyle",
  "revalidateFilter",
  "saveConfig",
  "scanMapLayers",
  "seedDeclaredFilter",
  "setAvailableFields",
  "setFilter",
  "syncFilterField",
  "syncSourceMeta",
  "unregisterFilterHosts",
  "warnDeclaration",
  "warnDeclaredFilter",
];
const surfaceNames = (proto: object): string[] =>
  Object.getOwnPropertyNames(proto)
    .filter(name => name !== "constructor")
    .sort((a, b) => a.localeCompare(b));

describe("HeatmapManager prototype surface", () => {
  it("keeps every public method on the prototype", () => {
    expect(surfaceNames(HeatmapManager.prototype)).toEqual(MANAGER_SURFACE);
  });

  it("installs every contracted method on the prototype", () => {
    const missing = MANAGER_SURFACE.filter(
      name =>
        typeof (HeatmapManager.prototype as unknown as Record<string, unknown>)[
          name
        ] !== "function",
    );
    expect(missing).toEqual([]);
  });

  it("installs no uncontracted method on the prototype", () => {
    const extra = surfaceNames(HeatmapManager.prototype).filter(
      name => !MANAGER_SURFACE.includes(name),
    );
    expect(extra).toEqual([]);
  });

  it("every contracted method is an explicit class method, not a table entry", () => {
    // The prototype table is gone, so the contract now pins the explicit
    // class methods themselves. The surface equality is pinned by the test
    // above; this one checks each name is an own descriptor. Routing through
    // the part factories is pinned in composition.test.ts.
    for (const name of MANAGER_SURFACE) {
      const own = Object.getOwnPropertyDescriptor(HeatmapManager.prototype, name);
      expect(typeof own?.value, name).toBe("function");
    }
  });

  it("no instance shadows a contracted prototype method", () => {
    // The contract above pins the prototype descriptors; an own property set in
    // the constructor would shadow a method for that instance and still pass.
    const m = makeManager();
    const shadowed = MANAGER_SURFACE.filter(name =>
      Object.prototype.hasOwnProperty.call(m, name),
    );
    expect(shadowed).toEqual([]);
  });

  it("bites when a method is missing or an extra one appears", () => {
    const fake: Record<string, () => void> = {};
    for (const name of MANAGER_SURFACE) fake[name] = () => {};
    delete fake.redrawHeatmap;
    fake.unexpectedMigrationArtifact = () => {};
    const names = surfaceNames(fake);
    expect(names).not.toEqual(MANAGER_SURFACE);
    expect(names).not.toContain("redrawHeatmap");
    expect(names).toContain("unexpectedMigrationArtifact");
  });
});

/** Keys of each createHeatmap* factory, parsed from composition.ts source.
 *  Parsed rather than imported: the factories are manager-private and must not
 *  become an export just for a test. */
const factoryKeySets = (src: string): Record<string, string[]> => {
  const sets: Record<string, string[]> = {};
  const factory =
    /const (createHeatmap[A-Za-z]+) = \(host[^)]*\) => \(\{([\s\S]*?)\n\}\);/g;
  for (const match of src.matchAll(factory)) {
    sets[match[1]] = [...match[2].matchAll(/^ {2}([a-zA-Z_]+):/gm)].map(key => key[1]);
  }
  return sets;
};

/** The six collaborator factories partition the surface: their union is
 *  MANAGER_SURFACE minus the methods that read the owner handle directly, and
 *  no key belongs to two factories. */
const DIRECT_METHODS = new Set([
  "init",
  "loadSavedConfig",
  "clearSavedConfig",
  "flush",
]);
const factoryProblems = (src: string, surface: readonly string[]): string[] => {
  const sets = factoryKeySets(src);
  const problems: string[] = [];
  const factories = Object.keys(sets).sort();
  if (factories.length !== 6) {
    problems.push(`expected six factories, found ${factories.length}`);
  }
  const expected = new Set(surface.filter(name => !DIRECT_METHODS.has(name)));
  const owner = new Map<string, string>();
  for (const name of factories) {
    for (const key of sets[name]) {
      const previous = owner.get(key);
      if (previous !== undefined) {
        problems.push(`${key}: claimed by both ${previous} and ${name}`);
      }
      owner.set(key, name);
    }
  }
  for (const key of expected) {
    if (!owner.has(key)) problems.push(`${key}: no factory owns it`);
  }
  for (const key of owner.keys()) {
    if (!expected.has(key)) problems.push(`${key}: factory key not in the surface`);
  }
  return problems;
};

describe("HeatmapManager collaborator composition", () => {
  const COMPOSITION = "foliplus/js/control/HeatmapControl/manager/composition.ts";
  const read = (rel: string): string =>
    readFileSync(resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

  it("the six factories partition the surface", () => {
    expect(factoryProblems(read(COMPOSITION), MANAGER_SURFACE)).toEqual([]);
  });

  it("turns RED on a fake factory key", () => {
    const source = read(COMPOSITION);
    const injected = source.replace(
      "  initCaches: () => initMethods.initCaches(host),",
      "  initCaches: () => initMethods.initCaches(host),\n  ghostMethod: () => initMethods.initCaches(host),",
    );
    expect(injected).not.toBe(source);
    expect(factoryProblems(injected, MANAGER_SURFACE)).toContain(
      "ghostMethod: factory key not in the surface",
    );
  });
});
