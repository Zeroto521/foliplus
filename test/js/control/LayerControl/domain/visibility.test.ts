// test/js/control/LayerControl/domain/visibility — the visibility part's branches over injected deps.
import { between, makeFeatures } from "../controller.fixture.js";
import { seed } from "../seed.fixture.js";
import { paneCapableLayer } from "../ui/apply.fixture.js";
import { type UiTestMap, makeDerivedUI } from "../ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { LayerRegistry, ensureLayerApi } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { createVisibilityPart } from "#control/LayerControl/domain/visibility.js";

const layerInfo = seed({ id: "l1", role: "overlay", opacity: 1 });

type VisibilityDeps = Parameters<typeof createVisibilityPart>[0];

const makePart = (overrides: Partial<VisibilityDeps> = {}) => {
  const ui = makeDerivedUI({
    intentVisible: vi.fn(() => true),
    applyVisibility: vi.fn(() => true),
    intentStore: { get: () => undefined },
    c: { filterCache: { getRevision: () => 0 } },
    focusController: makeDerivedUI({ focusingLayerId: null }),
    listPanel: {},
    overlayPanel: {},
    config: {},
  });
  const registry = new LayerRegistry([layerInfo]);
  const map: UiTestMap = {
    on: vi.fn(),
    off: vi.fn(),
    eachLayer: vi.fn(),
    invalidateSize: vi.fn(),
    hasLayer: vi.fn(() => true),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    getZoom: vi.fn(() => 10),
    getContainer: vi.fn(() => document.createElement("div")),
    getPane: vi.fn(() => null),
    createPane: vi.fn(() => document.createElement("div")),
    getMinZoom: vi.fn(() => 0),
    getMaxZoom: vi.fn(() => 18),
    _container: document.createElement("div"),
    _layers: {},
    attributionControl: { _attributions: {}, _update: vi.fn() },
    foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
  };
  const layer = paneCapableLayer();
  const api = ensureLayerApi(map);
  const deps: VisibilityDeps = {
    uiOf: () => ui,
    registryOf: () => registry,
    mapOf: () => map,
    resolveLayer: () => layer,
    ensureFilterFeatures: () => null,
    layerApiOf: () => api,
    warn: vi.fn(),
    ...overrides,
  };
  return { part: createVisibilityPart(deps), ui, registry, map, layer, deps, api };
};

describe("domain/visibility part", () => {
  it("answers intent reads from the registry and the panel", () => {
    const { part, ui, registry } = makePart();
    expect(part.intentVisible("l1")).toBe(true);
    vi.mocked(ui.intentVisible).mockReturnValue(false);
    expect(part.intentVisible("l1")).toBe(false);
    registry.remove("l1");
    expect(part.intentVisible("ghost")).toBe(true);
    expect(part.intentVisible("l1")).toBe(true);
  });

  it("refuses a visibility write without a registry entry or a panel", () => {
    const { part, ui, registry } = makePart();
    expect(part.setVisibleCore("l1", true)).toBe(true);
    expect(ui.applyVisibility).toHaveBeenCalledWith("l1", true);
    registry.remove("l1");
    expect(part.setVisibleCore("l1", true)).toBe(false);
    registry.upsert(layerInfo);
    const detached = makePart({
      uiOf: () => null,
      registryOf: () => registry,
    });
    expect(detached.part.setVisibleCore("l1", true)).toBe(false);
    expect(detached.deps.warn).toHaveBeenCalledWith(
      "setVisible called before the panel is attached; no-op",
    );
  });

  it("returns null for an unknown id, a detached panel or a lost registry entry", () => {
    const { part, registry } = makePart();
    expect(part.visibilityQueryOf("l1")).not.toBeNull();
    registry.remove("l1");
    expect(part.visibilityQueryOf("ghost")).toBeNull();
    registry.upsert(layerInfo);
    const detached = makePart({ uiOf: () => null });
    expect(detached.part.visibilityQueryOf("l1")).toBeNull();
    expect(part.visibilityQueryOf("l1")).not.toBeNull();
    registry.remove("l1");
    expect(part.visibilityQueryOf("l1")).toBeNull();
  });

  it("reads the container face and the filter factor, not a folded DOM class", () => {
    const face = document.createElement("div");
    const folded = document.createElement("div");
    folded.classList.add(CONST.CLASSES.FOLDED);
    const layer = {
      getContainer: () => face,
      __parent: { getContainer: () => folded },
      options: {},
    };
    const { part, api } = makePart({
      resolveLayer: () => layer,
      ensureFilterFeatures: () => makeFeatures(),
    });
    vi.spyOn(api, "getFilterValue").mockReturnValue(between("value", [1, 4]));
    const query = part.visibilityQueryOf("l1");
    expect(query).not.toBeNull();
    expect(query!.factors.container).toBe(true);
    expect(query!.factors.filter).toBe(true);
    // Runtime proof for the removed readback: FOLDED is painted on panel rows,
    // not on layer containers, so even an injected class on the container chain
    // must not hide the layer — there is no ancestor factor to flip (the fold
    // owner is the fold store, and the panel projection owns the hiding).
    expect(query!.isVisible).toBe(true);
  });

  it("keeps the filter factor true when a layer has features but no filter", () => {
    const { part } = makePart({
      ensureFilterFeatures: () => makeFeatures(),
    });
    expect(part.visibilityQueryOf("l1")!.factors.filter).toBe(true);
  });

  it("prices a container-less layer from its auto pane and tolerates a missing face", () => {
    const pane = document.createElement("div");
    const map: {
      hasLayer: () => boolean;
      getPane: () => HTMLElement | null;
      getZoom: () => number;
    } = { hasLayer: () => true, getPane: () => pane, getZoom: () => 10 };
    const first = makePart({ mapOf: () => map });
    expect(first.part.visibilityQueryOf("l1")!.factors.container).toBe(true);
    map.getPane = () => null;
    const second = makePart({ mapOf: () => map });
    expect(second.part.visibilityQueryOf("l1")!.factors.container).toBe(true);
    map.hasLayer = () => false;
    const third = makePart({ mapOf: () => map });
    expect(third.part.visibilityQueryOf("l1")!.factors.container).toBe(false);
  });

  it("projects the public verdict from the same query", () => {
    const { part } = makePart();
    expect(part.visibilityOf("l1")).toEqual({ isVisible: true, reason: null });
    const { part: detached } = makePart({ uiOf: () => null });
    expect(detached.visibilityOf("l1")).toBeNull();
  });
});
