import { initMocks, makeEnv, makeManagerMock } from "./setup.js";
import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import type { MeasureManager } from "#control/MeasureControl/manager/index.js";
import { PolygonMode } from "#control/MeasureControl/mode/index.js";
import type { attachPolygonUI as PolygonAttach } from "#control/MeasureControl/ui/index.js";
import * as Util from "#control/MeasureControl/util.js";

// Capture attachPolygonUI's opts so the start-path onDelete/onUpdate
// callbacks (store.update/remove by polyId) can be exercised directly.
const { attachPolygonUIMock } = vi.hoisted(() => ({
  attachPolygonUIMock: vi.fn(
    (_mgr: unknown, opts: Parameters<typeof PolygonAttach>[1]) => {
      capturedPolygonOpts = opts;
      return () => {};
    },
  ),
}));
let capturedPolygonOpts: Parameters<typeof PolygonAttach>[1] | null = null;

vi.mock("#control/MeasureControl/ui/index.js", async importOriginal => {
  const actual =
    await importOriginal<typeof import("#control/MeasureControl/ui/index.js")>();
  return { ...actual, attachPolygonUI: attachPolygonUIMock };
});

beforeEach(() => {
  initMocks();
  capturedPolygonOpts = null;
});

describe("PolygonMode — marker click stops map propagation", () => {
  it("does not add a duplicate point when re-clicking an existing node", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    expect(clickHandler).toBeDefined();

    // Confirmed nodes are the only circleMarkers here — the preview cursor
    // dot is not created until the cursor moves.
    const confirmedMarkers = () =>
      window.L.circleMarker.mock.results.map((r: { value: unknown }) => r.value);
    const pt1 = { lat: 30, lng: 120 };
    const pt2 = { lat: 31, lng: 121 };
    clickHandler({ latlng: pt1 });
    clickHandler({ latlng: pt2 });
    expect(confirmedMarkers()).toHaveLength(2);

    const marker2 = confirmedMarkers()[1];
    const markerClickHandler = marker2.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    expect(markerClickHandler).toBeDefined();

    const leafletEvent = { latlng: pt2, originalEvent: {} as { _stopped?: boolean } };
    markerClickHandler(leafletEvent);

    expect(window.L.DomEvent.stopPropagation).toHaveBeenCalledWith(leafletEvent);
    expect(leafletEvent.originalEvent._stopped).toBe(true);
    expect(confirmedMarkers()).toHaveLength(2);
  });
});

describe("PolygonMode — drawing polyline uses PATH_PREVIEW", () => {
  it("creates polygon preview lines with PATH_PREVIEW class", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const polylineCall = window.L.polyline.mock.calls.find(
      ([, opts]: [unknown, { className?: string }]) =>
        opts.className === Util.pathClass(CONST.CLASSES.PATH_PREVIEW),
    );
    expect(polylineCall).toBeDefined();
  });
});

describe("PolygonMode — click stops propagation to data layers", () => {
  it("calls L.DomEvent.stopPropagation when placing a point", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    expect(clickHandler).toBeDefined();

    const leafletEvent = {
      latlng: { lat: 30, lng: 120 },
      originalEvent: {} as { _stopped?: boolean },
    };
    clickHandler(leafletEvent);

    expect(window.L.DomEvent.stopPropagation).toHaveBeenCalledWith(leafletEvent);
    expect(leafletEvent.originalEvent._stopped).toBe(true);
  });
});

describe("PolygonMode — confirmedPoly uses PATH_DASHED", () => {
  it("creates a polyline with PATH_DASHED class for confirmed segments", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const polylineCall = window.L.polyline.mock.calls.find(
      ([, opts]: [unknown, { className?: string }]) =>
        opts.className === Util.pathClass(CONST.CLASSES.PATH_DASHED),
    );
    expect(polylineCall).toBeDefined();
  });
});

describe("PolygonMode — label count equals n-1", () => {
  function run(manager: MeasureManager, mode: PolygonMode) {
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();
    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    return clickHandler;
  }

  function segLabelCount() {
    return window.L.marker.mock.calls.filter(
      ([, opts]: [unknown, { icon?: { _mockDivIconHtml?: string } }]) => {
        const iconOpts = opts?.icon;
        if (!iconOpts || !iconOpts._mockDivIconHtml) return false;
        return iconOpts._mockDivIconHtml.includes("foliplus-measure-label-mid");
      },
    ).length;
  }

  it("creates 2 segLabels for 3 points", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    const clickHandler = run(manager, mode);
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    clickHandler({ latlng: { lat: 32, lng: 122 } });
    expect(segLabelCount()).toBe(2);
  });

  it("does not create extra label when re-clicking a node", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    const clickHandler = run(manager, mode);
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    const before = segLabelCount();
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    expect(segLabelCount()).toBe(before);
  });
});

describe("PolygonMode — finish saves centroid", () => {
  it("persists center when the polygon is finished", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    // Draw 3 points
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    clickHandler({ latlng: { lat: 32, lng: 120 } });
    // Double-click to finish
    const dblHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "dblclick",
    )?.[1];
    dblHandler({ latlng: { lat: 32, lng: 120 } });

    expect(manager.store.add).toHaveBeenCalled();
    const saved = manager.store.all()[0] as MeasureData;
    expect(saved.center).toBeDefined();
    expect(typeof saved.center!.lng).toBe("number");
    expect(typeof saved.center!.lat).toBe("number");
    expect(saved.area).toBeGreaterThan(0); // Util.area computed at finish
    expect(saved.segments).toBeDefined();
    expect(saved.segments!.length).toBe(3); // 3 sides incl. closing
    expect(saved.segments![0].bearing).toBeDefined(); // bearing added

    // Exercise the start-path onDelete/onUpdate callbacks captured by the
    // attachPolygonUI mock so the store.update/remove lines are covered.
    expect(capturedPolygonOpts).toBeDefined();
    const storeUpdate = manager.store.update as Mock;
    storeUpdate.mockClear();
    capturedPolygonOpts!.onUpdate();
    expect(manager.store.update).toHaveBeenCalledWith(saved.id, expect.anything());
    const storeRemove = manager.store.remove as Mock;
    storeRemove.mockClear();
    capturedPolygonOpts!.onDelete();
    expect(manager.store.remove).toHaveBeenCalledWith(saved.id);
    expect(manager.store.all().length).toBe(0);
  });

  it("ends the mode when a complete polygon is committed (dblclick finish)", () => {
    // Regression (polygon finish leaves the mode active): the >=3-point finish path ran only this.modeCleanup()
    // and never clearActiveMode, so after a dblclick finalization currentMode
    // stayed POLYGON and the Escape routing (manager.ts onKeyDown) returned
    // early without clearing the mode — leaving the measuring cursor and the
    // high-priority Escape registered. Distance's finish path calls
    // clearActiveMode(); polygon must match.
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    clickHandler({ latlng: { lat: 32, lng: 120 } });
    const dblHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "dblclick",
    )?.[1];
    dblHandler({ latlng: { lat: 32, lng: 120 } });

    expect(mode.isFinished).toBe(true);
    // The finish path itself ends the mode (same contract as distance).
    expect(manager.clearActiveMode).toHaveBeenCalled();
  });
});

describe("PolygonMode — toGeoFeature", () => {
  it("returns a Polygon with area in properties", () => {
    const feature = PolygonMode.toGeoFeature(makeEnv(), {
      id: "p1",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
        { lng: 122, lat: 32 },
        { lng: 121, lat: 32 },
      ],
      area: 50000,
    });
    expect(feature.type).toBe("Feature");
    expect(feature.properties!.type).toBe("polygon");
    expect(feature.properties!.area).toBe(50000);
    expect(feature.geometry?.type).toBe("Polygon");
    expect((feature.geometry as GeoJSON.Polygon).coordinates[0]).toHaveLength(5);
    expect((feature.geometry as GeoJSON.Polygon).coordinates[0][0]).toEqual(
      (feature.geometry as GeoJSON.Polygon).coordinates[0][4],
    );
  });

  it("has NAME_LABEL and TYPE static properties", async () => {
    const { PolygonMode } = await import("#control/MeasureControl/mode/index.js");
    expect(PolygonMode.NAME_LABEL).toBe("Area Measurement");
    expect(PolygonMode.NAME_LABEL_KEY).toContain("name_polygon");
  });

  it("includes persisted center in properties", () => {
    const feature = PolygonMode.toGeoFeature(makeEnv(), {
      id: "p2",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
      ],
      center: { lng: 121.5, lat: 31.5 },
    });
    expect(feature.properties!.center).toEqual({ lng: 121.5, lat: 31.5 });
  });

  it("leaves center undefined for legacy data without it", () => {
    const feature = PolygonMode.toGeoFeature(makeEnv(), {
      id: "p3",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
      ],
    });
    expect(feature.properties!.center).toBeUndefined();
  });
});

describe("PolygonMode — restore", () => {
  it("rebuilds a polygon with nodes and labels from persisted data", () => {
    const manager = makeManagerMock();
    PolygonMode.restore(manager, {
      id: "p_r1",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
        { lng: 121.5, lat: 32 },
      ],
      segments: [
        { lng: 122, lat: 31, distance: 1500, bearing: 90 },
        { lng: 121.5, lat: 32, distance: 1500, bearing: 45 },
      ],
      area: 50000,
    });

    expect(window.L.polygon).toHaveBeenCalled();
    expect(window.L.circleMarker).toHaveBeenCalled(); // nodes
    expect(window.L.marker).toHaveBeenCalled(); // labels + del icons
    expect(manager.layers.addLayer).toHaveBeenCalled();
  });

  it("restores polygon without segments", () => {
    const manager = makeManagerMock();
    PolygonMode.restore(manager, {
      id: "p_r2",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
        { lng: 121.5, lat: 32 },
      ],
    });
    expect(window.L.polygon).toHaveBeenCalled();
  });

  it("invokes restore's onDelete and onUpdate callbacks", () => {
    const manager = makeManagerMock();
    const data: MeasureData = {
      id: "p_cb",
      type: "polygon",
      points: [
        { lng: 121, lat: 31 },
        { lng: 122, lat: 31 },
        { lng: 121.5, lat: 32 },
      ],
      segments: [],
      area: 0,
    };
    manager.store.hydrate([data]);
    PolygonMode.restore(manager, data);

    expect(capturedPolygonOpts).toBeDefined();

    // onUpdate recomputes area/segments/center and persists via store.update.
    capturedPolygonOpts!.onUpdate();
    expect(manager.store.update).toHaveBeenCalledWith(
      data.id,
      expect.objectContaining({
        area: expect.any(Number),
        segments: expect.any(Array),
      }),
    );

    // onDelete removes the measurement and persists.
    vi.mocked(manager.store.remove).mockClear();
    capturedPolygonOpts!.onDelete();
    expect(manager.store.remove).toHaveBeenCalledWith(data.id);
    expect(manager.store.all().length).toBe(0);
  });
});

describe("PolygonMode — cleanup", () => {
  it("runs the registered cleanup callback", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();
    mode.cleanup();

    // start() binds map events; cleanup() unbinds via modeCleanup
    expect(mode.modeCleanup).toBeNull(); // cleanup consumed the callback
    // next cleanup is a safe no-op
    expect(() => mode.cleanup()).not.toThrow();
  });

  it("removes the preview cursor node when the mode is aborted", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const handlers = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "mousemove",
    )?.[1];
    const click = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];

    // Place one vertex and move, so a live cursor node exists when the mode
    // is aborted. This is the path the finish handler never takes: cleanup
    // runs while the node is still mounted.
    click({ latlng: { lat: 30, lng: 120 } });
    handlers({ latlng: { lat: 31, lng: 121 } });
    const cursor = window.L.circleMarker.mock.results.at(-1).value;

    mode.cleanup();
    expect(manager.layers.removeLayer).toHaveBeenCalledWith(cursor);
  });
});

describe("PolygonMode — preview cursor node", () => {
  it("mounts a non-interactive hollow node only after the first point", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    // Entering the mode adds only the drawing scaffolding — poly, confirmedPoly,
    // previewPoly, finalPoly. Nothing until the cursor actually moves.
    const addLayerCalls = manager.layers.addLayer.mock.calls;
    expect(addLayerCalls).toHaveLength(4);
    window.L.circleMarker.mockClear();

    const handlers = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "mousemove",
    )?.[1];
    // Before the first point the move handler bails out entirely.
    handlers({ latlng: { lat: 29, lng: 118 } });
    expect(window.L.circleMarker.mock.calls).toHaveLength(0);

    const click = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    click({ latlng: { lat: 30, lng: 120 } });
    handlers({ latlng: { lat: 31, lng: 121 } });

    // Exactly one new circleMarker — the confirmed node for the first point
    // and this cursor dot — nothing else.
    const cursorCall = window.L.circleMarker.mock.calls.at(-1) as [
      unknown,
      { interactive: boolean; className: string },
    ];
    expect(cursorCall[0]).toEqual({ lat: 31, lng: 121 });
    expect(cursorCall[1].interactive).toBe(false);
    expect(cursorCall[1].className).toBe(Util.nodeClass("hollow"));

    // Mounted through addPreview in the node pane, above the graph pane.
    const cursor = window.L.circleMarker.mock.results.at(-1).value;
    expect(manager.layers.addLayer).toHaveBeenCalledWith(cursor, CONST.PANES.NODE);
  });

  it("moves the node with the cursor and removes it when the shape is finished", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const handlers = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "mousemove",
    )?.[1];
    const click = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    const contextmenu = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "contextmenu",
    )?.[1];

    click({ latlng: { lat: 30, lng: 120 } });
    click({ latlng: { lat: 31, lng: 121 } });
    click({ latlng: { lat: 32, lng: 122 } });
    handlers({ latlng: { lat: 33, lng: 123 } });
    const first = window.L.circleMarker.mock.results.at(-1).value;

    // The cursor node is recreated on every move rather than moved in place:
    // the preview polygon's `setLatLngs` triggers Leaflet's `_updatePath` →
    // `setPane`, which re-sorts the SVG root and would paint over a node
    // that only ever calls `setLatLng`. Re-adding each frame keeps "attach
    // order == paint order" as an explicit invariant (PR #252).
    handlers({ latlng: { lat: 34, lng: 124 } });
    const second = window.L.circleMarker.mock.results.at(-1).value;
    expect(second).not.toBe(first);
    expect(window.L.circleMarker.mock.calls.at(-1)?.[0]).toEqual({
      lat: 34,
      lng: 124,
    });
    // The previous node was dropped from the map before the new one was
    // added, so there is never a stale duplicate cursor dot.
    expect(manager.layers.removeLayer).toHaveBeenCalledWith(first);
    expect(manager.layers.addLayer).toHaveBeenCalledWith(second, CONST.PANES.NODE);

    contextmenu({ latlng: { lat: 34, lng: 124 }, originalEvent: {} });
    expect(manager.layers.removeLayer).toHaveBeenCalledWith(second);
  });

  it("removes the node when the draw is aborted mid-way", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const handlers = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "mousemove",
    )?.[1];
    const click = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    const contextmenu = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "contextmenu",
    )?.[1];

    click({ latlng: { lat: 30, lng: 120 } });
    handlers({ latlng: { lat: 31, lng: 121 } });
    const cursor = window.L.circleMarker.mock.results.at(-1).value;

    // Right-clicking with fewer than three vertices is not a valid polygon,
    // so the mode aborts and cleans up instead of finalizing. The cursor node
    // must leave the map with the other drawing scaffolding.
    manager.clearActiveMode = vi.fn();
    contextmenu({ latlng: { lat: 31, lng: 121 }, originalEvent: {} });
    expect(manager.layers.removeLayer).toHaveBeenCalledWith(cursor);
    expect(manager.clearActiveMode).toHaveBeenCalled();
  });

  it("places an interactive node marker on each confirmed vertex", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const click = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    click({ latlng: { lat: 30, lng: 120 } });
    const firstNode = window.L.circleMarker.mock.results.at(-1).value;
    // A hollow node that is still interactive: this is a placed vertex, not
    // the transient cursor dot, so the marker must be front-most.
    expect(window.L.circleMarker.mock.calls.at(-1)[1].interactive).not.toBe(false);
    expect(firstNode.bringToFront).toHaveBeenCalled();

    // Re-clicking the last placed vertex finishes the polygon.
    const markerClick = firstNode.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    vi.mocked(manager.store.add).mockClear();
    markerClick({ latlng: { lat: 30, lng: 120 }, originalEvent: {} });
    expect(manager.store.add).not.toHaveBeenCalled();

    click({ latlng: { lat: 31, lng: 121 } });
    click({ latlng: { lat: 32, lng: 122 } });
    vi.mocked(manager.store.add).mockClear();
    markerClick({ latlng: { lat: 30, lng: 120 }, originalEvent: {} });
    expect(manager.store.add).toHaveBeenCalled();
  });
});

describe("PolygonMode — finishOnExit contract", () => {
  const clickHandlerOf = (manager: MeasureManager) =>
    manager.map.on.mock.calls.find(([event]: [unknown]) => event === "click")?.[1] as (
      e: unknown,
    ) => void;

  it("finalizes a complete in-flight polygon (>=3 points) and returns true", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = clickHandlerOf(manager);
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    clickHandler({ latlng: { lat: 32, lng: 122 } });

    expect(mode.finishOnExit()).toBe(true);
    expect(mode.isFinished).toBe(true);
    // The finalized polygon is stored as content (the row survives).
    expect(manager.store.all()).toHaveLength(1);
  });

  it("discards a sparse in-flight polygon (<3 points) and returns false", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = clickHandlerOf(manager);
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });

    expect(mode.finishOnExit()).toBe(false);
    expect(mode.isFinished).toBe(false);
    expect(manager.store.all()).toHaveLength(0);
  });

  it("returns false once already finished", () => {
    const manager = makeManagerMock();
    const mode = new PolygonMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.POLYGON;
    mode.start();

    const clickHandler = clickHandlerOf(manager);
    clickHandler({ latlng: { lat: 30, lng: 120 } });
    clickHandler({ latlng: { lat: 31, lng: 121 } });
    clickHandler({ latlng: { lat: 32, lng: 122 } });
    expect(mode.finishOnExit()).toBe(true);

    expect(mode.finishOnExit()).toBe(false);
  });
});
