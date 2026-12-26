import { installStubs, makeConfig, makeMgr } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import * as UI from "#control/MeasureControl/ui/index.js";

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

describe("attachDistanceUI", () => {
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
    const nodeMarkers = [makeLayer("n1"), makeLayer("n2")];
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
      ],
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    };
  };

  it("binds click handlers on the polyline and nodes", () => {
    const opts = makeOpts();
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );
    expect(opts.finalPoly.on).toHaveBeenCalledWith("click", expect.any(Function));
    expect(opts.nodeMarkers[0].on).toHaveBeenCalledWith("click", expect.any(Function));
  });

  it("creates a delete icon per node", () => {
    const opts = makeOpts();
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );
    expect(buildDelIcon).toHaveBeenCalled();
  });

  it("reads the delete-icon titles through the manager-bound translator (injected config), not window.CONFIG", () => {
    const savedConf = window.CONFIG;
    window.CONFIG = {
      ...savedConf,
      name: "MeasureControl",
      locale_tables: { en: { "MeasureControl.del_all": "AMBIENT del_all" } },
    };
    try {
      const config = makeConfig({
        locale_tables: { en: { "MeasureControl.del_all": "INJECTED del_all" } },
      });
      const mgr = makeMgr(config);
      UI.attachDistanceUI(mgr, makeOpts());

      const titles = buildDelIcon.mock.calls.map((c: any) => c[1]?.title);
      expect(titles).toEqual(["INJECTED del_all", "INJECTED del_all"]);
      expect(mgr.T).toHaveBeenCalledWith("del_all");
      expect(mgr.T).not.toHaveBeenCalledWith("del_node");
    } finally {
      window.CONFIG = savedConf;
    }
  });

  it("re-titles the last endpoint's ✕ to del_all when a 3-point distance collapses to 2 (regression)", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const mgr = makeMgr();
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const segLabels = [0, 1].map(() => ({
      on: vi.fn(),
      setLatLng: vi.fn(),
      setIcon: vi.fn(),
    }));

    UI.attachDistanceUI(mgr, {
      layers,
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(pt => ({
        on: vi.fn(),
        off: vi.fn(),
        getLatLng: vi.fn(() => pt),
        setLatLng: vi.fn(),
      })),
      segLabels,
      points,
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    const lastDel = buildDelIcon.mock.results[2].value;
    const iconEl = { title: "" };
    lastDel.getElement.mockReturnValue(iconEl);

    const middleDel = buildDelIcon.mock.results[1].value;
    middleDel._delClick();

    expect(iconEl.title).toBe("Delete measurement");
    expect(mgr.T).toHaveBeenCalledWith("del_all");
  });

  it("registers a drag toggle so edit mode enables node drag directly", () => {
    const mgr = makeMgr();
    const opts = makeOpts();
    UI.attachDistanceUI(
      mgr,
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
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

  it("keeps the overlay opener on the last endpoint's ✕ after collapsing to 2 points (regression)", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const mgr = makeMgr();
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const segLabels = [0, 1].map(() => ({
      on: vi.fn(),
      setLatLng: vi.fn(),
      setIcon: vi.fn(),
    }));

    UI.attachDistanceUI(mgr, {
      layers,
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(pt => ({
        on: vi.fn(),
        off: vi.fn(),
        getLatLng: vi.fn(() => pt),
        setLatLng: vi.fn(),
      })),
      segLabels,
      points,
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    const middleDel = buildDelIcon.mock.results[1].value;
    const lastDel = buildDelIcon.mock.results[2].value;

    const postBindClickHandlers: Array<(e: any) => void> = [];
    lastDel.on.mockImplementation((ev: string, fn: (e: any) => void) => {
      if (ev === "click") postBindClickHandlers.push(fn);
      return lastDel;
    });
    lastDel.off.mockImplementation(() => lastDel);

    middleDel._delClick();

    expect(postBindClickHandlers.length).toBeGreaterThanOrEqual(1);

    for (const fn of postBindClickHandlers) {
      const nonXEvent = { originalEvent: { target: { closest: vi.fn(() => null) } } };
      expect(() => fn(nonXEvent)).not.toThrow();
    }
  });

  it("re-registers the correct number of labels after deleting an inner node (regression)", () => {
    const registerLabel = vi.fn(() => () => {});
    const mgr = { ...makeMgr(), registerLabel } as unknown as ReturnType<
      typeof makeMgr
    > as unknown as ReturnType<typeof makeMgr>;
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const mkNode = (pt: L.LatLng) => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => pt),
      setLatLng: vi.fn(),
    });
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];

    const onDelete = vi.fn();
    const onUpdate = vi.fn();
    UI.attachDistanceUI(mgr, {
      layers,
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: [0, 1].map(() => ({
        on: vi.fn(),
        setLatLng: vi.fn(),
        setIcon: vi.fn(),
      })),
      points,
      onDelete,
      onUpdate,
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    expect(registerLabel).toHaveBeenCalledTimes(2);

    const middleDel = buildDelIcon.mock.results[1].value;
    const beforeCalls = registerLabel.mock.calls.length;

    middleDel._delClick();

    expect(onDelete).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalled();
    expect(registerLabel.mock.calls.length).toBeGreaterThan(beforeCalls);
  });

  it("gives the last segment label (the cumulative total) a higher priority than the others", () => {
    const registerLabel = vi.fn(() => () => {});
    const mkLabel = () => ({ on: vi.fn(), setLatLng: vi.fn(), setIcon: vi.fn() });
    const points = [0, 1, 2, 3].map(i => {
      return { lat: i, lng: i };
    });

    UI.attachDistanceUI(
      { ...makeMgr(), registerLabel } as unknown as ReturnType<typeof makeMgr>,
      {
        layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
        finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
        nodeMarkers: points.map(pt => ({
          on: vi.fn(),
          off: vi.fn(),
          getLatLng: vi.fn(() => pt),
          setLatLng: vi.fn(),
        })),
        segLabels: points.slice(0, -1).map(() => mkLabel()),
        points,
        onDelete: vi.fn(),
        onUpdate: vi.fn(),
      } as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    const priorities = registerLabel.mock.calls.map((c: any) => c[1]);
    expect(priorities).toEqual([
      CONST.LABEL_PRIORITY_BY_ROLE.SEGMENT,
      CONST.LABEL_PRIORITY_BY_ROLE.SEGMENT,
      CONST.LABEL_PRIORITY_BY_ROLE.TOTAL,
    ]);
    expect(CONST.LABEL_PRIORITY_BY_ROLE.TOTAL).toBeGreaterThan(
      CONST.LABEL_PRIORITY_BY_ROLE.SEGMENT,
    );
    expect(CONST.LABEL_PRIORITY_BY_ROLE.TOTAL).toBeLessThan(
      CONST.LABEL_PRIORITY_BY_ROLE.CENTROID,
    );
  });

  it("re-registers the total priority after deleting an inner node", () => {
    const registerLabel = vi.fn(() => () => {});
    const mkLabel = () => ({ on: vi.fn(), setLatLng: vi.fn(), setIcon: vi.fn() });
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];

    UI.attachDistanceUI(
      { ...makeMgr(), registerLabel } as unknown as ReturnType<typeof makeMgr>,
      {
        layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
        finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
        nodeMarkers: points.map(pt => ({
          on: vi.fn(),
          off: vi.fn(),
          getLatLng: vi.fn(() => pt),
          setLatLng: vi.fn(),
        })),
        segLabels: [0, 1].map(() => mkLabel()),
        points,
        onDelete: vi.fn(),
        onUpdate: vi.fn(),
      } as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    expect(registerLabel.mock.calls.map((c: any) => c[1])).toEqual([
      CONST.LABEL_PRIORITY_BY_ROLE.SEGMENT,
      CONST.LABEL_PRIORITY_BY_ROLE.TOTAL,
    ]);

    buildDelIcon.mock.results[1].value._delClick();

    const lastCall = registerLabel.mock.calls.at(-1) as any[];
    expect(lastCall?.[1]).toBe(CONST.LABEL_PRIORITY_BY_ROLE.TOTAL);
  });
});

describe("attachDistanceUI — drag flow", () => {
  const mkNode = (pt: L.LatLng) => ({
    on: vi.fn(),
    off: vi.fn(),
    getLatLng: vi.fn(() => pt),
    setLatLng: vi.fn(),
  });

  const mkLabel = () => ({
    on: vi.fn(),
    setLatLng: vi.fn(),
    setIcon: vi.fn(),
  });

  it("translates the whole distance when dragging the first node", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const nodeMarkers = points.map(mkNode);
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn((l: any) => l),
      unregister: vi.fn(),
    };

    UI.attachDistanceUI(makeMgr(), {
      layers,
      finalPoly,
      nodeMarkers,
      segLabels: [mkLabel(), mkLabel()],
      points,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    // dragHandlers[0] is the first node's drag (translate whole).
    dragHandlers[0]!.onDrag!({ lat: 5, lng: 5 });

    expect(points).toEqual([
      { lat: 5, lng: 5 },
      { lat: 6, lng: 6 },
      { lat: 7, lng: 7 },
    ]);
    expect(finalPoly.setLatLngs).toHaveBeenCalledWith(points);
    expect(nodeMarkers[0].setLatLng).toHaveBeenCalledWith({ lat: 5, lng: 5 });
    expect(nodeMarkers[1].setLatLng).toHaveBeenCalledWith({ lat: 6, lng: 6 });
    expect(nodeMarkers[2].setLatLng).toHaveBeenCalledWith({ lat: 7, lng: 7 });
  });

  it("updates only the dragged point when dragging a non-first node", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };

    UI.attachDistanceUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly,
      nodeMarkers: points.map(mkNode),
      segLabels: [mkLabel(), mkLabel()],
      points,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate: vi.fn(),
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    // dragHandlers[1] is the middle node's drag (single-point update).
    dragHandlers[1]!.onDrag!({ lat: 3, lng: 3 });

    expect(points).toEqual([
      { lat: 0, lng: 0 },
      { lat: 3, lng: 3 },
      { lat: 2, lng: 2 },
    ]);
    expect(finalPoly.setLatLngs).toHaveBeenCalledWith(points);
  });

  it("fires onUpdate from onEnd after dragging the first node", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ];
    const onUpdate = vi.fn();

    UI.attachDistanceUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: [mkLabel()],
      points,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate,
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    dragHandlers[0]!.onEnd!({ lat: 5, lng: 5 });

    expect(onUpdate).toHaveBeenCalledWith(points);
  });

  it("fires onUpdate from onEnd after dragging a non-first node", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const onUpdate = vi.fn();

    UI.attachDistanceUI(makeMgr(), {
      layers: { removeLayer: vi.fn(), addLayer: vi.fn(l => l), unregister: vi.fn() },
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers: points.map(mkNode),
      segLabels: [mkLabel(), mkLabel()],
      points,
      id: "test-id",
      onDelete: vi.fn(),
      onUpdate,
    } as unknown as Parameters<typeof UI.attachDistanceUI>[1]);

    dragHandlers[1]!.onEnd!({ lat: 9, lng: 9 });

    expect(onUpdate).toHaveBeenCalledWith(points);
  });
});

describe("attachDistanceUI — whole-distance delete flow", () => {
  it("runs the dispose body and removes the whole measurement on del-all ✕ click", () => {
    const points = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ];
    const mgr = makeMgr();
    const finalPoly = { on: vi.fn(), setLatLngs: vi.fn() };
    const nodeMarkers = points.map(pt => ({
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => pt),
      setLatLng: vi.fn(),
    }));
    const segLabels = [
      {
        on: vi.fn(),
        setLatLng: vi.fn(),
        setIcon: vi.fn(),
      },
    ];
    const registerLabel = vi.fn(() => vi.fn(() => {}));
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };

    UI.attachDistanceUI(
      { ...mgr, registerLabel } as unknown as ReturnType<typeof makeMgr>,
      {
        layers,
        finalPoly,
        nodeMarkers,
        segLabels,
        points,
        id: "test-id",
        onDelete: vi.fn(),
        onUpdate: vi.fn(),
      } as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    // With 2 points, both endpoints are del-all. Clicking either triggers
    // deleteMeasurement, which runs dispose() → dragBinds[i].cleanup() +
    // unregisterSegLabels() + unregisterDragToggle().
    const firstEndpointDel = buildDelIcon.mock.results[0].value;
    firstEndpointDel._delClick();

    expect(registerLabel).toHaveBeenCalled();
    // dispose's removeLayers fans out to finalPoly + nodes + segLabels + delMarkers.
    // The last call is the fan-out (resortLayers' per-layer calls came first).
    const removedArgs = (layers.removeLayer.mock.calls.at(-1) ?? []) as any[];
    expect(removedArgs).toContain(finalPoly);
    expect(removedArgs).toContain(nodeMarkers[0]);
    expect(removedArgs).toContain(segLabels[0]);
    expect(layers.unregister).toHaveBeenCalled();
  });
});

describe("attachDistanceUI — edge cases", () => {
  const mkNode = (pt: L.LatLng) => ({
    on: vi.fn(),
    off: vi.fn(),
    getLatLng: vi.fn(() => pt),
    setLatLng: vi.fn(),
  });
  const mkLabel = () => ({ on: vi.fn(), setLatLng: vi.fn(), setIcon: vi.fn() });

  const makeOpts = (points: L.LatLng[], overrides: Record<string, any> = {}) => {
    const layers = {
      removeLayer: vi.fn(),
      addLayer: vi.fn(l => l),
      unregister: vi.fn(),
    };
    const nodeMarkers = points.map(mkNode);
    const segLabels = points.slice(0, -1).map(() => mkLabel());
    return {
      layers,
      finalPoly: { on: vi.fn(), setLatLngs: vi.fn() },
      nodeMarkers,
      segLabels,
      points,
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
    ]);
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    // Middle node's getLatLng no longer matches any point — ptIdx === -1 → early return.
    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });
    const onDelete = opts.onDelete;
    const onUpdate = opts.onUpdate;

    buildDelIcon.mock.results[1].value._delClick();

    expect(onDelete).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("splices the node and calls onUpdate from the delete callback", () => {
    const onUpdate = vi.fn();
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: 3 },
      ],
      { onUpdate },
    );
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    // 4 points → splice 1 → 3 remaining; `points.length === 2` is false, so the
    // last-endpoint rebind block is skipped.
    buildDelIcon.mock.results[1].value._delClick();

    expect(onUpdate).toHaveBeenCalledWith(opts.points);
    expect(opts.points).toHaveLength(3);
  });

  it("calls onUpdate from the first node's onEnd", () => {
    const onUpdate = vi.fn();
    const opts = makeOpts(
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 1 },
      ],
      { onUpdate },
    );
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    dragHandlers[0]!.onEnd!({ lat: 5, lng: 5 });

    expect(onUpdate).toHaveBeenCalledWith(opts.points);
  });

  it("returns early from a non-first node's onDrag when its position no longer matches any point", () => {
    const opts = makeOpts([
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ]);
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });
    const pointsBefore = opts.points.length;
    const polySetLatLngs = opts.finalPoly.setLatLngs;

    dragHandlers[1]!.onDrag!({ lat: 9, lng: 9 });

    // Early return: points unchanged, setLatLngs not called.
    expect(opts.points).toHaveLength(pointsBefore);
    expect(polySetLatLngs).not.toHaveBeenCalled();
  });

  it("returns early from a non-first node's onEnd when its position no longer matches", () => {
    const opts = makeOpts([
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ]);
    UI.attachDistanceUI(
      makeMgr(),
      opts as unknown as Parameters<typeof UI.attachDistanceUI>[1],
    );

    opts.nodeMarkers[1].getLatLng.mockReturnValue({ lat: 999, lng: 999 });

    dragHandlers[1]!.onEnd!({ lat: 9, lng: 9 });

    expect(opts.points).toHaveLength(3);
  });
});
