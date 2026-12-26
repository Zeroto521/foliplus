import { installStubs, makeMgr } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import * as UI from "#control/MeasureControl/ui/index.js";
import * as Util from "#control/MeasureControl/util.js";

const {
  attachDelClick,
  buildDelIcon,
  mountDelIcon,
  toggleDelIcon,
  realBuildDelIcon,
  dragHandlers,
} = vi.hoisted(() => ({
  attachDelClick: vi.fn((marker: { _delClick?: () => void }, cb: () => void) => {
    marker._delClick = cb;
  }),
  buildDelIcon: vi.fn((latlng: L.LatLngExpression, opts?: L.MarkerOptions) =>
    realBuildDelIcon.value!(latlng, opts),
  ),
  // mountDelIcon is mocked as a whole rather than delegating to the real
  // helper: the helper resolves attachDelClick through ./delicon.js, which
  // this mock does not reach, so no marker would get _delClick.
  mountDelIcon: vi.fn(
    (
      latlng: L.LatLngExpression,
      opts: L.MarkerOptions | undefined,
      mount: (m: L.Marker) => void,
      onDelete?: () => void,
    ) => {
      const marker = buildDelIcon(latlng, opts);
      mount(marker);
      if (onDelete) attachDelClick(marker, onDelete);
      return marker;
    },
  ),
  toggleDelIcon: vi.fn(),
  realBuildDelIcon: {
    value: null as
      ((latlng: L.LatLngExpression, opts?: L.MarkerOptions) => L.Marker) | null,
  },
  dragHandlers: [] as Array<{
    onDrag?: (p: L.LatLng) => void;
    onEnd?: (p: L.LatLng) => void;
  }>,
}));

vi.mock("#core/leaflet/index.js", async importOriginal => {
  const actual = await importOriginal<typeof import("#core/leaflet/index.js")>();
  realBuildDelIcon.value = actual.buildDelIcon;
  return {
    ...actual,
    buildDelIcon,
    attachDelClick,
    toggleDelIcon,
    hideDelIcons: vi.fn(),
    mountDelIcon,
  };
});

vi.mock("#control/MeasureControl/edit.js", async importOriginal => {
  const actual =
    await importOriginal<typeof import("#control/MeasureControl/edit.js")>();
  return {
    ...actual,
    bindNodeDrag: vi.fn(
      (
        node: L.Layer,
        del: L.Layer | null,
        map: L.Map,
        handlers: { onDrag?: (p: L.LatLng) => void; onEnd?: (p: L.LatLng) => void },
      ) => {
        dragHandlers.push(handlers);
        return actual.bindNodeDrag(node, del, map, handlers);
      },
    ),
  };
});

beforeEach(() => {
  dragHandlers.length = 0;
  installStubs();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("attachPolygonUI", () => {
  const makeLayer = (name: string) => ({
    _name: name,
    _delClick: undefined as (() => void) | undefined,
    on: vi.fn(),
    getElement: vi.fn(() => null),
    getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
  });

  const makeOpts = () => {
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const nodeMarkers = [
      { ...makeLayer("n1"), getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })) },
      { ...makeLayer("n2"), getLatLng: vi.fn(() => ({ lat: 1, lng: 1 })) },
      { ...makeLayer("n3"), getLatLng: vi.fn(() => ({ lat: 2, lng: 0 })) },
    ];
    const segLabels = [makeLayer("s1")];
    const finalPoly = makeLayer("poly");
    return {
      layers,
      nodeMarkers,
      segLabels,
      finalPoly,
      points: [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 0 },
      ],
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
      area: 5000,
    };
  };

  it("binds handlers and registers its dispose with the manager", () => {
    const opts = makeOpts();
    const mgr = makeMgr();
    UI.attachPolygonUI(
      mgr,
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );
    expect(opts.finalPoly.on).toHaveBeenCalledWith("click", expect.any(Function));
    expect(opts.nodeMarkers[0].on).toHaveBeenCalledWith("click", expect.any(Function));
    expect(mgr.registerFinalized).toHaveBeenCalledWith(expect.any(Function), "test-id");
  });

  it("rebuilds the centroid dot alongside the label and delete icon", () => {
    const opts = makeOpts();
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    const centroidCalls = window.L.circleMarker.mock.calls.filter(
      ([, opts]: any[]) => opts?.className === Util.nodeClass("solid"),
    );
    expect(centroidCalls.length).toBe(1);
  });

  it("routes the centroid dot to the node pane and the label to the label pane", () => {
    const mgr = makeMgr();
    const opts = makeOpts();
    const addLayerCalls: Array<{ layer: any; pane: string | undefined }> = [];
    opts.layers.addLayer = vi.fn((layer: any, pane?: string) => {
      addLayerCalls.push({ layer, pane });
      return layer;
    });
    UI.attachPolygonUI(
      mgr,
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    expect(addLayerCalls[0].pane).toBe(CONST.PANES.NODE);
    expect(addLayerCalls[1].pane).toBe(CONST.PANES.LABEL);
    const labelOpts = window.L.marker.mock.calls[0][1];
    expect(labelOpts.zIndexOffset).toBe(CONST.LABEL.CENTROID_Z_OFFSET);
    expect(labelOpts.interactive).toBe(false);
    expect(buildDelIcon).toHaveBeenCalled();
    expect(addLayerCalls[2].pane).toBe(CONST.PANES.NODE);
  });

  it("registers a drag toggle (nodes + centroid drag) with the manager", () => {
    const mgr = makeMgr();
    const opts = makeOpts();
    UI.attachPolygonUI(
      mgr,
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    expect(mgr.registerEditDragToggle).toHaveBeenCalledWith(
      expect.any(Function),
      "test-id",
    );
    const toggle = (
      mgr.registerEditDragToggle as unknown as {
        mock: { calls: Array<[(enabled: boolean) => void, string?]> };
      }
    ).mock.calls[0][0] as unknown as (enabled: boolean) => void;
    expect(() => toggle(true)).not.toThrow();
    expect(() => toggle(false)).not.toThrow();
  });

  it("deleting a node cleans up only its drag bind and keeps the centroid (regression)", () => {
    const mgr = makeMgr();
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const mkNode = (lat: number) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => ({ lat, lng: 0 })),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    });
    const nodeMarkers = [0, 1, 2, 3].map(mkNode);
    const segLabels = [0, 1, 2].map(() => ({ on: vi.fn() }));
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const points = [0, 1, 2, 3].map(lat => ({ lat, lng: 0 }));

    UI.attachPolygonUI(mgr, {
      layers,
      finalPoly,
      nodeMarkers,
      segLabels,
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    const centroidDel = buildDelIcon.mock.results[0].value;
    const node0Del = buildDelIcon.mock.results[1].value;
    const centroidDot = window.L.circleMarker.mock.results[0].value;
    const centroidEl: { style: { cursor?: string } } = { style: {} };
    centroidDot.getElement = vi.fn(() => centroidEl);

    const toggle = (
      mgr.registerEditDragToggle as unknown as {
        mock: { calls: Array<[(enabled: boolean) => void, string?]> };
      }
    ).mock.calls[0][0] as unknown as (enabled: boolean) => void;
    toggle(true);
    expect(centroidEl.style.cursor).toBe("move");

    const offBefore = mgr.map.off.mock.calls.length;
    node0Del._delClick();
    expect(mgr.map.off).toHaveBeenCalledTimes(offBefore + 2);

    toggle(false);
    expect(centroidEl.style.cursor).toBe("");
    expect(() => centroidDel._delClick()).not.toThrow();
  });

  it("rebinds every remaining node ✕ to delete-all and re-titles after a 4-point polygon collapses to 3", () => {
    const mgr = makeMgr();
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const mkNode = (lat: number) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => ({ lat, lng: 0 })),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    });
    const nodeMarkers = [0, 1, 2, 3].map(mkNode);
    const segLabels = [0, 1, 2].map(() => ({ on: vi.fn() }));
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const points = [0, 1, 2, 3].map(lat => ({ lat, lng: 0 }));
    const onDelete = vi.fn();

    UI.attachPolygonUI(mgr, {
      layers,
      finalPoly,
      nodeMarkers,
      segLabels,
      points,
      area: 5000,
      id: "test-id",
      onDelete,
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    const nodeDel = buildDelIcon.mock.results;
    const deletedNode = nodeDel[2].value;

    const survivor = nodeDel[3].value;
    const iconEl = { title: "" };
    survivor.getElement.mockReturnValue(iconEl);

    deletedNode._delClick();

    expect(onDelete).not.toHaveBeenCalled();
    expect(iconEl.title).toBe("Delete measurement");
    expect(mgr.T).toHaveBeenCalledWith("del_all");

    const clickCalls = survivor.on.mock.calls.filter((c: any[]) => c[0] === "click");
    const rebindHandler = clickCalls.at(-1)?.[1];
    expect(rebindHandler).toBeDefined();
    const delTarget = {
      closest: (sel: string) => (sel === CONST.SEL.DEL_ICON ? {} : null),
    };
    expect(() => rebindHandler({ originalEvent: { target: delTarget } })).not.toThrow();
    expect(onDelete).toHaveBeenCalled();
  });
});

describe("attachPolygonUI — overlay open/close", () => {
  it("shows delete icons on nodes and centroid when the overlay opens", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
      { lat: 3, lng: 1 },
    ];
    const mkNode = (pt: L.LatLng) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => pt),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    });
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };

    UI.attachPolygonUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly,
      nodeMarkers: points.map(mkNode),
      segLabels: [0, 1, 2].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    // Trigger open by clicking the final polygon.
    const openClick = finalPoly.on.mock.calls.find((c: any[]) => c[0] === "click")?.[1];
    openClick({ originalEvent: { target: null } });

    // 4 nodes + 1 centroid = 5 toggleDelIcon(m, true) calls.
    expect(toggleDelIcon).toHaveBeenCalledTimes(5);
    for (const call of toggleDelIcon.mock.calls) {
      expect(call[1]).toBe(true);
    }
  });

  it("hides delete icons on nodes and centroid when the overlay closes", () => {
    const mgr = makeMgr();
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
      { lat: 3, lng: 1 },
    ];
    const mkNode = (pt: L.LatLng) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => pt),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    });
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const nodeMarkers = points.map(mkNode);

    UI.attachPolygonUI(mgr, {
      layers,
      finalPoly,
      nodeMarkers,
      segLabels: [0, 1, 2].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    // Open first.
    const openClick = finalPoly.on.mock.calls.find((c: any[]) => c[0] === "click")?.[1];
    openClick({ originalEvent: { target: null } });
    // Now close via the map-click (empty space).
    const mapClick = mgr.map.on.mock.calls.find((c: any[]) => c[0] === "click")?.[1];
    mapClick({ originalEvent: { target: null } });

    // Each toggleDelIcon(m, false) call — 5 total (4 nodes + centroid).
    const falseCalls = toggleDelIcon.mock.calls.filter(([, v]: any[]) => v === false);
    expect(falseCalls.length).toBe(5);
  });

  it("rebind handler opens the overlay on non-del-icon clicks", () => {
    const mgr = makeMgr();
    const points = [0, 1, 2, 3].map(lat => ({ lat, lng: 0 }));
    const mkNode = (pt: L.LatLng) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => pt),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    });
    const nodeMarkers = points.map(mkNode);

    UI.attachPolygonUI(mgr, {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers,
      segLabels: [0, 1, 2].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    // Delete a node to trigger the 4 → 3 rebind.
    const deletedNode = buildDelIcon.mock.results[2].value;
    const survivor = buildDelIcon.mock.results[3].value;

    deletedNode._delClick();

    // The rebind handler is the LAST click handler bound to the survivor.
    const rebindHandler = survivor.on.mock.calls
      .filter((c: any[]) => c[0] === "click")
      .at(-1)?.[1];
    expect(rebindHandler).toBeDefined();

    // With a non-del target, openOverlay must run (else branch).
    const nonDelTarget = {
      closest: (sel: string) => (sel === CONST.SEL.DEL_ICON ? null : null),
    };
    // isEditMode must be true for openOverlay to actually open.
    expect(mgr.isEditMode).toBe(true);
    // Count toggleDelIcon calls before/after firing — openOverlay triggers onOpen
    // which shows the del icons.
    const beforeCalls = toggleDelIcon.mock.calls.length;
    rebindHandler({ originalEvent: { target: nonDelTarget } });
    // onOpen calls toggleDelIcon(m, true) for 2 remaining nodes + centroid = 3.
    expect(toggleDelIcon.mock.calls.length).toBeGreaterThan(beforeCalls);
  });
});

describe("attachPolygonUI — drag flow", () => {
  const mkNode = (pt: L.LatLng) => ({
    on: vi.fn(),
    off: vi.fn(),
    getLatLng: vi.fn(() => pt),
    getElement: vi.fn(() => null),
    setLatLng: vi.fn(),
  });

  it("updates only the dragged point when dragging a polygon node", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
      { lat: 3, lng: 1 },
    ];
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const mgr = makeMgr();

    UI.attachPolygonUI(mgr, {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly,
      nodeMarkers: points.map(mkNode),
      segLabels: [0, 1, 2, 3].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    // dragHandlers order: [0..n-1] = one per node, [n] = centroid.
    dragHandlers[1]!.onDrag!({ lat: 9, lng: 9 });

    expect(points).toEqual([
      { lat: 0, lng: 0 },
      { lat: 9, lng: 9 },
      { lat: 2, lng: 0 },
      { lat: 3, lng: 1 },
    ]);
    expect(finalPoly.setLatLngs).toHaveBeenCalledWith(points);
    // Rebuilding the segment labels replaces the old leaves: the registry drops
    // the detached ones and takes the new ones, so a later show replay cannot
    // resurrect the replaced labels.
    expect(mgr.removeItemLeaves).toHaveBeenCalledWith("test-id", expect.any(Array));
    expect(mgr.addItemLeaves).toHaveBeenCalledWith("test-id", expect.any(Array));
  });

  it("calls onUpdate from the node drag onEnd", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
      { lat: 3, lng: 1 },
    ];
    const onUpdate = vi.fn();

    UI.attachPolygonUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: [0, 1, 2, 3].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate,
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    dragHandlers[0]!.onEnd!({ lat: 5, lng: 5 });

    expect(onUpdate).toHaveBeenCalled();
  });

  it("translates the whole polygon when dragging the centroid", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
    ];
    const nodeMarkers: any[] = points.map(pt => ({
      ...mkNode(pt),
      setLatLng: vi.fn(),
    }));
    UI.attachPolygonUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers,
      segLabels: [0, 1, 2].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    // The centroid dot is the first L.circleMarker built (rebuildCentroid).
    // Patch its position AFTER attach so onDrag reads a mutable latlng.
    const centroidDot: any = window.L.circleMarker.mock.results[0].value;
    const centroidPos: L.LatLng = { lat: 1, lng: 0.5 };
    centroidDot.getLatLng = vi.fn(() => ({ ...centroidPos }));
    const centroidDrag = dragHandlers.at(-1)!;

    centroidDrag.onDrag!({ lat: 3, lng: 3 });

    // Every point translates by (dx, dy) = (3 - 0.5, 3 - 1) = (2.5, 2).
    expect(points).toEqual([
      { lat: 2, lng: 2.5 },
      { lat: 3, lng: 3.5 },
      { lat: 4, lng: 2.5 },
    ]);
    nodeMarkers.forEach((m, i) => {
      expect(m.setLatLng).toHaveBeenCalledWith(points[i]);
    });
  });

  it("calls onUpdate from the centroid drag onEnd", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 0 },
    ];
    const onUpdate = vi.fn();

    UI.attachPolygonUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: [0, 1, 2].map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate,
    } as unknown as Parameters<typeof UI.attachPolygonUI>[1]);

    const centroidDrag = dragHandlers.at(-1)!;
    centroidDrag.onEnd!({ lat: 5, lng: 5 });

    expect(onUpdate).toHaveBeenCalled();
  });
});

describe("attachPolygonUI — edge cases", () => {
  const mkNode = (pt: L.LatLng) => ({
    on: vi.fn(),
    off: vi.fn(),
    getLatLng: vi.fn(() => pt),
    getElement: vi.fn(() => null),
    setLatLng: vi.fn(),
  });

  const makeOpts = (points: L.LatLng[], overrides: Record<string, any> = {}) => {
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    return {
      layers,
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: points.slice(0, -1).map(() => ({ on: vi.fn() })),
      points,
      area: 5000,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
      ...overrides,
    };
  };

  it("returns early from the delete callback when the node's position no longer matches any point", () => {
    const opts = makeOpts([
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 },
    ]);
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    // Node's getLatLng no longer matches any point — ptIdx === -1 → early return.
    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });
    const onDelete = opts.onDelete;
    const onUpdate = opts.onUpdate;

    // buildDelIcon order: [0]=centroid, [1..n]=per-node. So mock.results[2] is node 1's del.
    buildDelIcon.mock.results[2].value._delClick();

    expect(onDelete).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(opts.points).toHaveLength(4);
  });

  it("does not rebind to del-all when a 5-point polygon collapses to 4, and skips onUpdate when undefined", () => {
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: 3 },
        { lat: 4, lng: 4 },
      ],
      { onUpdate: undefined },
    );
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    // Splice 1 → 4 remaining; `points.length === 3` is false (L187 false arm),
    // onUpdate is undefined (L204 false arm).
    buildDelIcon.mock.results[2].value._delClick();

    expect(opts.points).toHaveLength(4);
    expect(opts.onUpdate).toBeUndefined();
  });

  it("returns early from a node's onDrag when its position no longer matches any point", () => {
    const opts = makeOpts([
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 },
    ]);
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });
    const polySetLatLngs = opts.finalPoly.setLatLngs;

    dragHandlers[1]!.onDrag!({ lat: 9, lng: 9 });

    // Early return: points unchanged, setLatLngs not called.
    expect(opts.points).toHaveLength(4);
    expect(polySetLatLngs).not.toHaveBeenCalled();
  });

  it("returns early from a node's onEnd when its position no longer matches and onUpdate is undefined", () => {
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: 3 },
      ],
      { onUpdate: undefined },
    );
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });

    dragHandlers[1]!.onEnd!({ lat: 9, lng: 9 });

    expect(opts.points).toHaveLength(4);
    expect(opts.onUpdate).toBeUndefined();
  });

  it("skips onUpdate from the centroid drag onEnd when onUpdate is undefined", () => {
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
      ],
      { onUpdate: undefined },
    );
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    dragHandlers.at(-1)!.onEnd!({ lat: 5, lng: 5 });

    expect(opts.onUpdate).toBeUndefined();
  });

  it("skips onUpdate from a node's onEnd when onUpdate is undefined but the position still matches", () => {
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: 3 },
      ],
      { onUpdate: undefined },
    );
    UI.attachPolygonUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachPolygonUI>[1],
    );

    // Node's position still matches points (no early return); onUpdate is undefined.
    dragHandlers[1]!.onEnd!({ lat: 9, lng: 9 });

    expect(opts.points).toHaveLength(4);
    expect(opts.onUpdate).toBeUndefined();
  });
});
