// test/js/control/LayerControl/controller.persistence — deleting, dropping or
// resetting the last live intent never resurrects old persisted fields, while
// a filter-only layer survives an ordinary save until the filter writer clears it.
import { asDouble } from "#test/fixture.js";
import { initFixture, installLeafletGlobals } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  FILTER_SOURCE,
  type LabelConfig,
  type LayerFilter,
  type LayerIntentDoc,
  flushLayerDoc,
  layerDocKeyOf,
  layerIntentDomainOf,
} from "#core/layer/index.js";
import { writeIntent } from "#control/LayerControl/domain/intentWrite.js";
import { getIntent } from "#control/LayerControl/ui/intent.js";

const RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [10, 50],
};

const staleLayer = {
  overrides: ["isVisible", "opacity"],
  isVisible: false,
  opacity: 0.4,
  label: { isShown: true, field: "score", color: "#445566" },
  filter: { generic: { value: RANGE, owned: true } },
};

/** The seed's logical writer identity: it runs before the controller's owners
 *  exist, so its whole-domain write is legal while it is the only owner. */
const SEED_WRITER: object = {};

const seedStale =
  (layerState: unknown) =>
  (m: any): void => {
    window.map = m;
    layerIntentDomainOf(m, SEED_WRITER).submitSync(
      () =>
        ({
          renamedNames: {},
          layers: { base1: layerState },
        }) as LayerIntentDoc,
    );
  };

const storedLayer = (map: any): unknown =>
  (
    JSON.parse(window.localStorage.getItem(layerDocKeyOf(map)) ?? "null") as {
      intent?: { layers?: Record<string, unknown> };
    } | null
  )?.intent?.layers?.base1;

describe("LayerControl persistence — absent live rows never revive stale fields", () => {
  it("deleteLayer removes a layer that has overrides, label and a persisted filter", () => {
    const { manager, map } = initFixture({ beforeController: seedStale(staleLayer) });
    manager.label.setConfig(
      "base1",
      asDouble<LabelConfig>({
        isShown: true,
        field: "score",
        color: "#445566",
      }),
    );
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);
    expect(manager.label.configEntries().some(([id]) => id === "base1")).toBe(true);

    expect(manager.deleteLayer("base1")).toBe(true);
    flushLayerDoc(map);

    expect(storedLayer(map)).toBeUndefined();
    // Same id re-add (or a reload reading the cleared record) gets no old state.
    manager.registerLayer({ id: "base1", name: "Again", role: "overlay" });
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(getIntent(manager.ui!, "base1", "isVisible")).toBeUndefined();
    expect(getIntent(manager.ui!, "base1", "opacity")).toBeUndefined();
    expect(manager.label.configEntries().some(([id]) => id === "base1")).toBe(false);
  });

  it('clearPersisted("all") clears overrides, label, visible and filters from storage', () => {
    const { manager, map } = initFixture({ beforeController: seedStale(staleLayer) });
    manager.label.setConfig(
      "base1",
      asDouble<LabelConfig>({
        isShown: true,
        field: "score",
        color: "#445566",
      }),
    );
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);
    expect(manager.label.configEntries().some(([id]) => id === "base1")).toBe(true);

    expect(manager.clearPersisted("base1", "all")).toBe(true);
    flushLayerDoc(map);

    expect(storedLayer(map)).toBeUndefined();
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(getIntent(manager.ui!, "base1", "isVisible")).toBeUndefined();
    expect(getIntent(manager.ui!, "base1", "opacity")).toBeUndefined();
    expect(manager.label.configEntries().some(([id]) => id === "base1")).toBe(false);
  });

  it("resetting the last visible override removes it while keeping only the stored filter", () => {
    const { manager, map } = initFixture({
      beforeController: seedStale({
        overrides: ["isVisible"],
        isVisible: false,
        filter: { generic: { value: RANGE, owned: true } },
      }),
    });
    expect(getIntent(manager.ui!, "base1", "isVisible")).toBe(false);

    writeIntent(manager.ui!.intentStore, {
      kind: "clear",
      id: "base1",
      key: "isVisible",
    });
    manager.ui!.saveState();
    flushLayerDoc(map);

    expect(storedLayer(map)).toEqual({
      filter: { generic: { value: RANGE, owned: true } },
    });
    expect(getIntent(manager.ui!, "base1", "isVisible")).toBeUndefined();
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);
  });

  it('clearPersisted("all") returns true and saves when only a label config exists', () => {
    const { manager, map } = initFixture({
      beforeController: (m: any) => {
        window.map = m;
      },
    });
    manager.label.setConfig(
      "base1",
      asDouble<LabelConfig>({
        isShown: true,
        field: "score",
        color: "#445566",
      }),
    );
    expect(manager.clearPersisted("base1", "all")).toBe(true);
    flushLayerDoc(map);
    expect(storedLayer(map)).toBeUndefined();
    expect(manager.label.configEntries().some(([id]) => id === "base1")).toBe(false);
  });

  it('clearPersisted("all") clears a hostless filter-only record and returns true', () => {
    const { manager, map } = initFixture({
      beforeController: seedStale({
        overrides: [],
        filter: { generic: { value: RANGE, owned: true } },
      }),
    });
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);
    expect(manager.clearPersisted("base1", "all")).toBe(true);
    flushLayerDoc(map);
    expect(storedLayer(map)).toBeUndefined();
    expect(manager.getFilterValue("base1", FILTER_SOURCE.GENERIC)).toBeUndefined();
  });

  it('clearPersisted("all") disposes of the generic host and the next ensure re-registers it', () => {
    installLeafletGlobals();
    const leaf = new window.L.Polygon();
    leaf.feature = { properties: { score: 3 } };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(leaf)),
    };
    Object.setPrototypeOf(layer, new window.L.Path());
    const { manager } = initFixture({
      data: [{ id: "p1", name: "P", role: "overlay", layer }],
    });
    // The generic host is registered eagerly at layer registration.
    expect(manager.getFilterSlot("p1", FILTER_SOURCE.GENERIC)).not.toBeNull();
    manager.setLayerFilter("p1", RANGE);
    expect(manager.getFilterValue("p1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);

    // clearPersisted("all") dispatches a whole-layer FILTER_RESET, which
    // disposes of every host of the layer in the store (not just deleteLayer).
    expect(manager.clearPersisted("p1", "all")).toBe(true);

    // A stale local "already registered" flag would make ensureHost a no-op
    // and genericFilterModel would answer null forever.
    const model = manager.genericFilterModel("p1");
    expect(model).not.toBeNull();
    expect(model?.dimensions.length).toBeGreaterThan(0);
    manager.setLayerFilter("p1", RANGE);
    expect(manager.getFilterValue("p1", FILTER_SOURCE.GENERIC)).toEqual(RANGE);
  });

  it('clearPersisted("all") returns false without saving when only a bare live host exists', () => {
    const { manager } = initFixture();
    manager.registerFilterHost({
      layerId: "ghostProbe",
      source: "bare",
      contractVersion: 1,
      host: {
        normalize: (filter: LayerFilter) => filter,
        apply: vi.fn(),
        invalidate: vi.fn(),
      },
    });
    expect(manager.getFilterSlot("ghostProbe", "bare")).not.toBeNull();
    const save = vi.spyOn(manager.ui!, "saveState");
    expect(manager.clearPersisted("ghostProbe", "all")).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('clearPersisted("all") clears a declaration-only slot and reports true once', () => {
    const { manager } = initFixture({
      beforeController: (m: any) => {
        window.map = m;
      },
    });
    const save = vi.spyOn(manager.ui!, "saveState");
    manager.setFilterDeclaration("ghostLayer", "points", RANGE);
    expect(manager.getFilterValue("ghostLayer", "points")).toEqual(RANGE);

    expect(manager.clearPersisted("ghostLayer", "all")).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    // Three-state contract: ghostLayer is not a live registry row and no
    // filter state remains, so the read answers `null` (not registered).
    expect(manager.getFilterValue("ghostLayer", "points")).toBeNull();
    expect(manager.getFilterSlot("ghostLayer", "points")).toBeNull();

    expect(manager.clearPersisted("ghostLayer", "all")).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("deleteLayer clears non-generic persisted slots and declarations for the id", () => {
    const { manager, map } = initFixture({
      beforeController: seedStale({
        overrides: [],
        filter: { "dynamic:points": { value: RANGE, owned: true } },
      }),
    });
    manager.setFilterDeclaration("base1", "measure", RANGE);
    expect(manager.getFilterValue("base1", "points")).toEqual(RANGE);
    expect(manager.getFilterValue("base1", "measure")).toEqual(RANGE);

    expect(manager.deleteLayer("base1")).toBe(true);
    flushLayerDoc(map);

    expect(storedLayer(map)).toBeUndefined();
    // Three-state contract: after delete the layer id is not registered, so
    // the read answers `null` for both sources.
    expect(manager.getFilterValue("base1", "points")).toBeNull();
    expect(manager.getFilterValue("base1", "measure")).toBeNull();
    expect(manager.getFilterSlot("base1", "measure")).toBeNull();
  });
});
