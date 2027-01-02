// test/js/control/HeatmapControl/scan/filter.declared.test.ts — the declared filter guards: extent clamping, out-of-extent literals, and the one-shot seed contract.
import {
  RANGE,
  USER_RANGE,
  fsGet,
  fsHas,
  fsOwned,
  fsRestore,
  makeConfig,
  makeCtrl,
  makeManager,
  seedable,
  snapshot,
  stubFeatures,
  stubPointLayers,
} from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LayerFilter,
  layerDocKeyOf,
  snapshotFromFeatures,
} from "#core/layer/index.js";

afterEach(() => {
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("HeatmapManager — declared filter guards", () => {
  beforeEach(() => window.localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("clamps the declared range to the snapshot extent", () => {
    const manager = seedable({ ...RANGE, range: [10, 500] });

    manager.seedDeclaredFilter();

    expect(fsGet(manager, "pts")).toEqual({
      kind: "atom",
      field: "score",
      op: "between",
      range: [10, 100],
    });
  });

  it("a declared range covering the whole extent is not a filter", () => {
    const manager = seedable({ ...RANGE, range: [0, 100] });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    // Covering the whole extent is the same state as "no filter", so it is a
    // legal no-op — reporting it would call a valid declaration a data problem.
    expect(warn).not.toHaveBeenCalled();
  });

  it("reports a field with no numeric extent and starts unfiltered", () => {
    const manager = seedable(RANGE);
    // The source has points but the field carries no value on any of them, so
    // the panel has no range to render the declaration on.
    manager.cache.snapshot = snapshotFromFeatures([{ lat: 0, lng: 0, fields: {} }]);
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("a snapshot that is not populated yet is not a data problem", () => {
    // The seed runs from the panel build, which can precede the source's first
    // paint. An empty snapshot then is timing, not a declaration defect:
    // reporting it would blame the author's declaration for an empty read —
    // and the report would be remembered in declarationWarned, silencing the
    // real problem once the data arrives.
    const manager = seedable(RANGE);
    manager.cache.snapshot = snapshotFromFeatures([]);
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});
    const debug = vi.spyOn(manager.log, "debug").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(String(debug.mock.calls[0][0])).toContain("not populated");
    expect(manager.state.declarationWarned.size).toBe(0);
  });

  it("a snapshot that was never built is not a data problem either", () => {
    // The other branch of the same timing check: no snapshot object at all (the
    // cache is cleared on a source or content change and the seed can run
    // before getSelectedPoints rebuilds it). Still not a declaration defect.
    const manager = seedable(RANGE);
    manager.cache.snapshot = null;
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});
    const debug = vi.spyOn(manager.log, "debug").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it("still reports the real missing extent once the frame arrives", () => {
    // Same manager, two phases: quiet while the snapshot is empty, then the
    // genuine report is not swallowed by a flag the empty read would have set.
    const manager = seedable(RANGE);
    manager.cache.snapshot = snapshotFromFeatures([]);
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});
    vi.spyOn(manager.log, "debug").mockImplementation(() => {});

    manager.seedDeclaredFilter();
    manager.cache.snapshot = {
      points: [{ lat: 0, lng: 0, fields: {} }],
      numericFields: ["score"],
      ranges: {},
    };
    manager.seedDeclaredFilter();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain("no usable extent");
  });

  it("an unrelated save persists the seeded declaration", () => {
    // Per the declaration-only contract: a seeded declaration is readable
    // after the load but is NEVER written to persistence. An unrelated save
    // (a color change) writes style fields only; the store's record stays
    // empty because the user never took the slot.
    const manager = seedable(RANGE);
    manager.seedDeclaredFilter();
    expect(fsGet(manager, "pts")).toEqual(RANGE);
    expect(fsOwned(manager, manager.layerId, "pts")).toBe(false);

    manager.saveConfig();
    // The old component key keeps only style fields — no filters, no flag.
    expect("filters" in (manager.loadSavedConfig() ?? {})).toBe(false);
    // The shared store key has no record either: nothing user-set.
    expect(window.localStorage.getItem(layerDocKeyOf(manager.map))).toBeNull();
    manager.clearSavedConfig();
  });

  it("seeds a hand-edited atom whose scalar value lies inside the extent", () => {
    // F15: CONF can be hand-edited into an equality atom. Its literal lies in
    // the field's extent [0, 100], so the seed hands it to the runtime's
    // normalizer unchanged; only literals outside the extent are refused.
    const manager = seedable({ kind: "atom", field: "score", op: "eq", value: 42 });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsGet(manager, "pts")).toEqual({
      kind: "atom",
      field: "score",
      op: "eq",
      value: 42,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reports an equality value outside the extent and starts unfiltered", () => {
    // An eq literal the data never holds keeps zero points; "declared" must
    // never mean "filtered to empty".
    const manager = seedable({ kind: "atom", field: "score", op: "eq", value: 1000 });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain("outside");
    expect(String(warn.mock.calls[0][1])).toContain("1000");
  });

  it("reports a not-equal value outside the extent and starts unfiltered", () => {
    const manager = seedable({ kind: "atom", field: "score", op: "ne", value: -5 });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain("outside");
  });

  it("reports an in-list whose literals fall outside the extent and starts unfiltered", () => {
    const manager = seedable({
      kind: "atom",
      field: "score",
      op: "in",
      values: [10, 1000],
    });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    // The whole atom is refused: a partially applied list would silently
    // rewrite the declaration. Only the offending literal is reported.
    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain("1000");
  });

  it("seeds an in-list whose literals all lie inside the extent", () => {
    const manager = seedable({
      kind: "atom",
      field: "score",
      op: "in",
      values: [10, 50],
    });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    expect(fsGet(manager, "pts")).toEqual({
      kind: "atom",
      field: "score",
      op: "in",
      values: [10, 50],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("reports a declaration outside the extent and starts unfiltered", () => {
    const manager = seedable({ ...RANGE, range: [1000, 2000] });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();

    // Clamping would collapse it onto one bound and hide the data; the seed
    // reports it and keeps the layer unfiltered instead.
    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("an invalid declaration stays undeclared after Clear and reload, warning once", () => {
    const manager = seedable({ ...RANGE, range: [1000, 2000] });
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();
    manager.seedDeclaredFilter();

    // Warn once per manager, never a half-applied clamp.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fsHas(manager, "pts")).toBe(false);

    // Clear returns to the declared state; the declaration is still invalid,
    // so the slot stays empty and the warning is not repeated.
    manager.resetState(makeConfig());
    manager.selectedLayerId = "pts";
    manager.availableFields = ["score"];
    manager.cache.snapshot = snapshot();
    manager.seedDeclaredFilter();
    expect(fsHas(manager, "pts")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);

    // A reload reads the same invalid declaration and starts undeclared too.
    const reloaded = seedable({ ...RANGE, range: [1000, 2000] });
    reloaded.seedDeclaredFilter();
    expect(fsHas(reloaded, "pts")).toBe(false);
  });

  it("keeps the declaration out when a restored per-source filter exists", () => {
    const manager = seedable(RANGE);
    const restored = USER_RANGE;
    fsRestore(manager, manager.layerId, "pts", restored);

    manager.seedDeclaredFilter();

    expect(fsGet(manager, "pts")).toEqual(restored);
  });

  it("ignores a declaration bound to a field the panel does not filter", () => {
    const manager = seedable({
      kind: "atom",
      field: "ghost",
      op: "between",
      range: [10, 50],
    });
    // The fixture's env log is a stub; the report goes through it, not console.
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});

    manager.seedDeclaredFilter();
    manager.seedDeclaredFilter();

    expect(fsHas(manager, "pts")).toBe(false);
    // The seed runs on every rebuild of the first open; one report is enough.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("seeds before the frame is drawn when the user picks a source", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const declared = {
      kind: "atom",
      field: "val",
      op: "between",
      range: [1, 2],
    } as LayerFilter;
    const manager = makeManager({ filter: declared as Record<string, unknown> });
    stubPointLayers([
      { id: "first", name: "First", extent: [] },
      { id: "second", name: "Second", extent: [] },
    ]);
    stubFeatures([
      { lat: 1, lng: 1, properties: { val: 1 } },
      { lat: 2, lng: 2, properties: { val: 3 } },
    ]);
    const ctrl = makeCtrl(manager);
    initScan(ctrl);
    // Two point layers: nothing is auto-selected, so the dropdown is the only
    // way in and the declaration has to cover it too.
    expect(manager.selectedLayerId).toBeNull();

    let filterAtRender: LayerFilter | undefined;
    const render = vi.spyOn(manager, "renderHexagons").mockImplementation(() => {
      filterAtRender = fsGet(manager, "second");
    });
    ctrl.layerSelect.value = "second";
    ctrl.layerSelect.onchange?.(new Event("change"));

    // The frame is drawn with the declaration already in the slot; seeding
    // after the draw would paint unfiltered and leave the panel ahead of it.
    expect(filterAtRender).toEqual(declared);
    expect(fsGet(manager, "second")).toEqual(declared);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("the factory Reset drops the ownership so the declaration returns", () => {
    const manager = seedable(RANGE);
    fsRestore(manager, manager.layerId, manager.selectedLayerId!, RANGE);

    manager.resetState(makeConfig());

    expect(fsOwned(manager, manager.layerId, manager.selectedLayerId!)).toBe(false);
    expect(manager.state.hasScanned).toBe(false);
  });

  it("a data change that drops the field re-seeds the declaration on rebuild", () => {
    const manager = seedable(RANGE);
    // Seed on first open: the declaration owns the slot.
    manager.seedDeclaredFilter();
    expect(fsGet(manager, "pts")).toEqual(RANGE);
    expect(fsOwned(manager, manager.layerId, manager.selectedLayerId!)).toBe(false);

    // Data change drops the field: the source's rebuilt snapshot no longer
    // carries "score". A public render of the selected source revalidates the
    // stored filter against it, normalizing to undefined and deleting the
    // slot (it is a statement about data that no longer exists).
    manager.cache.snapshot = snapshot({});
    manager.renderHexagons();
    expect(fsHas(manager, "pts")).toBe(false);

    // Rebuild: the snapshot is rebuilt with the field back and the manager
    // re-runs the one-shot declaration guard (seedDeclaredFilter, the panel
    // build entry), so the declaration re-seeds.
    manager.cache.snapshot = snapshot();
    manager.seedDeclaredFilter();
    expect(fsOwned(manager, manager.layerId, manager.selectedLayerId!)).toBe(false);
    expect(fsGet(manager, "pts")).toEqual(RANGE);
  });
});
