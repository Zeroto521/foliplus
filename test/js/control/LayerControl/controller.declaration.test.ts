// test/js/control/LayerControl/controller.declaration — generic filter declaration and model.
import { makeStore } from "./controller.fixture.js";
import { initFixture, makeDerivedUI, polygonLayer } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";

describe("generic filter declaration seeding", () => {
  // The author's declared filter (CONF data[].filter) is a construction-time
  // constant, not a user write: the constructor captures it on the shared
  // store's declaration channel (never persisted, never owned) and mirrors it
  // into the read-compatible map + registry slot exactly as the old
  // write-through did. A declaration-only slot must NOT answer isOwned, so a
  // later reload that re-seeds it keeps the declaration winning over a stale
  // persisted value.
  const declared = {
    kind: "atom",
    field: "mag",
    op: "between",
    range: [2, 8],
  } as const;

  it("seeds a declared filter as a store declaration, not an owned value", () => {
    const { manager } = initFixture({
      data: [
        {
          id: "overlay1",
          name: "Polygons",
          role: "overlay",
          layer: polygonLayer(),
          filter: declared,
        },
      ],
    });

    // The store carries the committed value read back as the declaration...
    expect(manager.getFilterValue("overlay1", FILTER_SOURCE.GENERIC)).toEqual(declared);
    // ...but the slot is NOT owned: a declaration is construction-time state,
    // and only a user write (setLayerFilter) takes the slot and persists.
    expect(
      manager.getFilterSlot("overlay1", FILTER_SOURCE.GENERIC)?.owned === true,
    ).toBe(false);
    // The registry row keeps the read-only declaration; the committed value is
    // the store's, which reads back the declaration until a user writes.
    expect(manager.layerRegistry.get("overlay1")!.declaredFilter).toEqual(declared);
    expect(manager.getFilterValue("overlay1", FILTER_SOURCE.GENERIC)).toEqual(declared);
  });

  it("a user write takes the slot, and the declaration no longer seeds it", () => {
    const { manager } = initFixture({
      data: [
        {
          id: "overlay1",
          name: "Polygons",
          role: "overlay",
          layer: polygonLayer(),
          filter: declared,
        },
      ],
    });

    // The user commits their own value over the declaration.
    manager.setLayerFilter("overlay1", {
      kind: "atom",
      field: "mag",
      op: "between",
      range: [4, 9],
    });
    expect(
      manager.getFilterSlot("overlay1", FILTER_SOURCE.GENERIC)?.owned === true,
    ).toBe(true);
    expect(manager.getFilterValue("overlay1", FILTER_SOURCE.GENERIC)).toEqual({
      kind: "atom",
      field: "mag",
      op: "between",
      range: [4, 9],
    });
    expect(manager.getFilterValue("overlay1", FILTER_SOURCE.GENERIC)).toEqual({
      kind: "atom",
      field: "mag",
      op: "between",
      range: [4, 9],
    });
  });

  it("a layer with no declared filter keeps no committed filter", () => {
    const { manager } = initFixture({
      data: [
        { id: "overlay1", name: "Polygons", role: "overlay", layer: polygonLayer() },
      ],
    });
    expect(manager.getFilterValue("overlay1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(manager.layerRegistry.get("overlay1")!.declaredFilter).toBeUndefined();
  });
});

describe("genericFilterModel — enum dimensions", () => {
  const seedFeatures = (
    manager: ReturnType<typeof makeManager>,
    features: Partial<import("#core/layer/index.js").LayerFilterFeatures>,
  ): void => {
    manager.filterCache.setFeatures("overlay1", {
      features: [],
      numericFields: [],
      ranges: {},
      enumFields: [],
      enumValues: {},
      total: 0,
      ...features,
    });
  };

  const makeManager = () => {
    const { manager } = initFixture({
      data: [
        { id: "overlay1", name: "Polygons", role: "overlay", layer: polygonLayer() },
      ],
    });
    manager.uiContainer = document.createElement("div");
    return manager;
  };

  it("produces an enum dimension for a string field and marks the field non-numeric", () => {
    const manager = makeManager();
    seedFeatures(manager, {
      enumFields: ["kind"],
      enumValues: { kind: ["a", "b", "c"] },
      total: 3,
    });
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });

    const model = manager.genericFilterModel("overlay1");
    expect(model).not.toBeNull();
    expect(model!.dimensions).toEqual([
      {
        kind: "enum",
        field: "kind",
        options: [
          { value: "a", label: "a" },
          { value: "b", label: "b" },
          { value: "c", label: "c" },
        ],
        multi: true,
        truncated: false,
      },
    ]);
    expect(model!.fields).toEqual([{ value: "kind", label: "kind", numeric: false }]);
  });

  it("offers numeric fields before enum fields in the picker", () => {
    const manager = makeManager();
    seedFeatures(manager, {
      numericFields: ["mag"],
      ranges: { mag: [0, 10] },
      enumFields: ["kind"],
      enumValues: { kind: ["a", "b"] },
      total: 5,
    });
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });

    const model = manager.genericFilterModel("overlay1");
    expect(model).not.toBeNull();
    expect(model!.dimensions.map(d => d.field)).toEqual(["mag", "kind"]);
    expect(model!.dimensions[0]).toMatchObject({ kind: "range", field: "mag" });
    expect(model!.dimensions[1]).toMatchObject({ kind: "enum", field: "kind" });
    expect(model!.fields).toEqual([
      { value: "mag", label: "mag", numeric: true },
      { value: "kind", label: "kind", numeric: false },
    ]);
  });

  it("returns null when the layer has neither numeric nor enum fields", () => {
    const manager = makeManager();
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });

    expect(manager.genericFilterModel("overlay1")).toBeNull();
  });
  it("treats an enum-only field set as filterable through the injected gate", () => {
    // The two disjuncts are separate evidence: a categorical-only layer
    // (no measurable attribute at all) must open the panel as well, so the
    // gate cannot reduce to "has a numeric field".
    const manager = makeManager();
    seedFeatures(manager, {
      enumFields: ["kind"],
      enumValues: { kind: ["a", "b"] },
      total: 2,
    });
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });
    // Numeric fields stay empty: the enumeration alone must carry the gate.
    expect(manager.genericFilterModel("overlay1")!.fields).toEqual([
      { value: "kind", label: "kind", numeric: false },
    ]);
    expect(manager.hasFilterFields("overlay1")).toBe(true);
  });

  it("truncates a large enum domain to the panel limit and marks it", () => {
    const manager = makeManager();
    const many = Array.from({ length: 60 }, (_, i) => `v${i}`);
    seedFeatures(manager, {
      enumFields: ["kind"],
      enumValues: { kind: many },
      total: 60,
    });
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });

    const model = manager.genericFilterModel("overlay1");
    expect(model).not.toBeNull();
    const dim = model!.dimensions[0];
    expect(dim.kind).toBe("enum");
    if (dim.kind !== "enum") throw new Error("expected enum dimension");
    expect(dim.truncated).toBe(true);
    expect(dim.options).toHaveLength(50);
    expect(dim.options[0]).toEqual({ value: "v0", label: "v0" });
    expect(dim.options[49]).toEqual({ value: "v49", label: "v49" });
  });

  it("tolerates an enum field whose value table is missing (corrupt store) without throwing", () => {
    const manager = makeManager();
    seedFeatures(manager, {
      enumFields: ["kind"],
      enumValues: {},
      total: 3,
    });
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });

    const model = manager.genericFilterModel("overlay1");
    expect(model).not.toBeNull();
    const dim = model!.dimensions[0];
    expect(dim.kind).toBe("enum");
    if (dim.kind !== "enum") throw new Error("expected enum dimension");
    expect(dim.options).toEqual([]);
    expect(dim.truncated).toBe(false);
  });

  it("returns null when the host snapshot is missing (defensive read)", () => {
    const manager = makeManager();
    manager.ui = makeDerivedUI({
      intentStore: makeStore(),
      // A bare cache with no seeded filterFeatures row: getFeatures
      // returns undefined, and the defensive read falls back to the empty
      // state (null) instead of throwing on a non-null assertion.
      colorSurface: {},
      currentColor: "#000000",
      dropPersistedLayerState: vi.fn(),
      saveState: vi.fn(),
      syncToggleAll: vi.fn(),
      syncNoBasemap: vi.fn(),
      renamedNames: {},
      saveNamesState: vi.fn(),
      invalidateFields: vi.fn(),
    });
    expect(manager.genericFilterModel("overlay1")).toBeNull();
  });
});

// ── LayerAPI.isFilterable: the panel gate as a public read ─────────────────
// The ⋮ menu's Filter entry and the public read are one judgement: the row
// declares the capability (`filterProvider` + `filterSetter`, never inferred
// from style delegation) and it has something to filter — the bounded probe,
// a committed/declared value, or a component-owned model.
describe("LayerAPI.isFilterable — the panel gate", () => {
  it("answers true for a generic data layer that carries a filterable field", () => {
    // The capability half is injected at registration; the presence half is
    // the bounded probe, so the menu renders an entry and the read agrees.
    const leaf = {
      options: {},
      feature: { properties: { mag: 1 } },
      getElement: () => document.createElement("path"),
    };
    const layer = { options: {}, eachLayer: (fn: (l: unknown) => void) => fn(leaf) };
    const { manager, map } = initFixture({
      data: [{ id: "gate1", name: "G", role: "overlay", layer }],
    });
    expect(manager.isFilterable("gate1")).toBe(true);
    // The public slot, not only the class method: the facade forwards to this
    // one judgement (the probe-true branch).
    expect(map.foliplus.LayerAPI.isFilterable("gate1")).toBe(true);
  });

  it("answers false when the row declares no filter capability", () => {
    // Base layers never receive the generic capability pair, so the menu shows
    // no Filter entry; the public read must not answer a yes the menu
    // contradicts.
    const { manager, map } = initFixture({
      data: [{ id: "gateBase", name: "Base", role: "base", layer: polygonLayer() }],
    });
    expect(manager.layerRegistry.get("gateBase")?.filterProvider).toBeNull();
    expect(manager.isFilterable("gateBase")).toBe(false);
    // The capability half alone can answer false through the public slot.
    expect(map.foliplus.LayerAPI.isFilterable("gateBase")).toBe(false);
  });

  it("answers true for a component-owned model with no generic field", () => {
    // The Heatmap shape: the row declares its own pair and its provider answers
    // a model, so the bounded generic probe reads false while the entry the
    // panel offers is real.
    const provider = vi.fn(() => ({ dimensions: [], kept: 0, total: 0 }));
    const { manager, map } = initFixture({ data: [] });
    manager.registerLayer({
      id: "gateOwned",
      name: "Owned",
      role: "overlay",
      layer: null,
      filterProvider: provider,
      filterSetter: () => {},
    });
    expect(manager.hasFilterFields("gateOwned")).toBe(false);
    expect(manager.isFilterable("gateOwned")).toBe(true);
    // The `filterProvider() !== null` branch, read through the public slot.
    expect(map.foliplus.LayerAPI.isFilterable("gateOwned")).toBe(true);
  });

  it("is mounted on the public facade as the same judgement", () => {
    // The mounted LayerAPI exposes the gate, not the bare probe: a consumer
    // reading `isFilterable` gets exactly what the menu decides.
    const { manager, map } = initFixture({ data: [] });
    manager.registerLayer({ id: "gate3", name: "G3", role: "overlay" });
    expect(map.foliplus.LayerAPI.isFilterable("gate3")).toBe(
      manager.isFilterable("gate3"),
    );
  });
});
