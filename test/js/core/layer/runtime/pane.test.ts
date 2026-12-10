import { resetLeafletMocks, specs } from "./pane.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneManager, layerPaneNamesOf } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";

beforeEach(resetLeafletMocks);

describe("PaneManager", () => {
  it("isDefaultPane returns true for standard Leaflet panes", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(pm.isDefaultPane("overlayPane")).toBe(true);
    expect(pm.isDefaultPane("markerPane")).toBe(true);
    expect(pm.isDefaultPane("tilePane")).toBe(true);
    expect(pm.isDefaultPane("shadowPane")).toBe(true);
    expect(pm.isDefaultPane("mapPane")).toBe(true);
  });

  it("isDefaultPane returns true for fallback panes", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(pm.isDefaultPane(`${CONST.FALLBACK_PANE_PREFIX}123`)).toBe(true);
    expect(pm.isDefaultPane(`${CONST.FALLBACK_PANE_PREFIX}xyz`)).toBe(true);
  });

  it("isDefaultPane returns false for custom panes", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(pm.isDefaultPane("foliplus-measure-graph")).toBe(false);
    expect(pm.isDefaultPane("foliplus-measure-label")).toBe(false);
    expect(pm.isDefaultPane("my-custom-pane")).toBe(false);
  });

  it("getLayerPanes returns the layer's custom pane", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: { pane: "foliplus-measure-graph" } };
    // discoverChildPanes walks options.pane on the layer itself
    const panes = pm.getLayerPanes(layer);
    expect(panes).toContain("foliplus-measure-graph");
  });

  it("getLayerPanes answers [] when a layer declares no pane", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    // Nothing in the tree names a custom pane, so there is nothing this tree
    // can prove. The pane a LayerSurface synthesizes is resolved from the
    // surface, not from here — "none" is the honest answer, not a guess at
    // Leaflet's shared panes.
    const layer = { options: {} };
    expect(pm.getLayerPanes(layer)).toEqual([]);
  });

  it("getLayerPanes answers [] when a layer's tree names only default panes", () => {
    // The realistic case: a Marker with pane: "markerPane" lives in Leaflet's
    // own shared pane, which discoverChildPanes filters out via isDefaultPane.
    // Returning that shared pane as "this layer's pane" would hand the caller
    // every other marker on the map, so the answer comes back empty.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: { pane: "markerPane" } };
    expect(pm.getLayerPanes(layer)).toEqual([]);
  });

  it("getLayerPanes never answers with a Leaflet shared pane", () => {
    // Regression gate for the pre-fix fallback ["overlayPane","markerPane"]:
    // the returned list is the contract "these panes are this layer's", so
    // an infrastructure pane in it means the caller now owns every layer's
    // pixels. Layers that name nothing, that name a shared pane, and that name
    // a real custom pane must all stay clear of the shared set.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const shared = new Set(["overlayPane", "markerPane", "tilePane", "shadowPane"]);
    for (const layer of [
      { options: {} },
      { options: { pane: "markerPane" } },
      { options: { pane: "tilePane" } },
      { options: { pane: "overlayPane" } },
      { options: { pane: "foliplus-measure-graph" } },
    ]) {
      for (const name of pm.getLayerPanes(layer)) {
        expect(shared.has(name)).toBe(false);
      }
    }
  });

  it("ensurePane reuses an existing pane without creating", () => {
    const existingPane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => existingPane),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const result = pm.ensurePane("foliplus-measure-graph", false, "measure");
    expect(map.createPane).not.toHaveBeenCalled();
    expect(result.pane).toBe(existingPane);
    expect(result.renderer).toBeNull();
  });

  it("ensurePane creates a pane and adds the layer-pane class", () => {
    const newPane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => null),
      createPane: vi.fn(() => newPane),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-measure-graph", false, "measure");
    expect(map.createPane).toHaveBeenCalledWith("foliplus-measure-graph");
    expect(newPane.classList.contains("foliplus-layer-pane")).toBe(true);
  });

  it("ensurePane sets provisional z-index on first creation only", () => {
    // First creation: each pane at BASE + its own order.
    // Re-entry (pane already exists) must NOT touch z-index — the ordering pass
    // may have already overwritten it with a position-based base.
    const panes: Record<string, HTMLElement> = {};
    const map = {
      getPane: vi.fn((name: string) => panes[name] ?? null),
      createPane: vi.fn((name: string) => {
        panes[name] = document.createElement("div");
        return panes[name];
      }),
    };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("graph", "node", "label"));

    pm.ensurePane("label", false, "t");
    pm.ensurePane("node", false, "t");
    pm.ensurePane("graph", false, "t");

    const base = CONST.Z_INDEX.BASE;
    const declared = specs("graph", "node", "label");
    for (const spec of declared) {
      expect(panes[spec.name]!.style.zIndex).toBe(String(base + spec.order));
    }

    // Simulate the ordering pass overwriting with a higher position-based base.
    panes["label"]!.style.zIndex = "622";
    pm.ensurePane("label", false, "t");
    expect(panes["label"]!.style.zIndex).toBe("622");
  });

  it("ensurePane creates an SVG renderer when needRenderer is true", () => {
    const pane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const result = pm.ensurePane("foliplus-measure-graph", true, "measure");
    expect(window.L.svg).toHaveBeenCalledWith({ pane: "foliplus-measure-graph" });
    expect(result.renderer).toBeDefined();
  });

  it("ensurePane skips the SVG renderer when needRenderer is false (canvas panes)", () => {
    const pane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const result = pm.ensurePane("foliplus-canvas-heat", false, "heat");
    expect(window.L.svg).not.toHaveBeenCalled();
    expect(result.renderer).toBeNull();
  });

  it("ensurePane reuses an existing renderer", () => {
    const pane = document.createElement("div");
    const renderer = { addTo: vi.fn() };
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
      _paneRenderers: { "foliplus-measure-graph": renderer },
    };
    const pm = new PaneManager(map);
    const result = pm.ensurePane("foliplus-measure-graph", true, "measure");
    expect(window.L.svg).not.toHaveBeenCalled();
    expect(result.renderer).toBe(renderer);
  });

  it("ensurePane registers a new renderer in Leaflet's registry", () => {
    // Leaflet's `getRenderer` hands a Path with no `options.renderer` whatever
    // `_paneRenderers` holds for its pane, so a renderer missing from that
    // registry lets Leaflet build a second <svg> in the same pane.
    const pane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
      _paneRenderers: {} as Record<string, unknown>,
    };
    const pm = new PaneManager(map);
    const result = pm.ensurePane("foliplus-measure-graph", true, "measure");
    expect(map._paneRenderers["foliplus-measure-graph"]).toBe(result.renderer);
  });
});

describe("layerPaneNamesOf", () => {
  it("keeps custom panes, drops default and absent ones", () => {
    const group = {
      options: {},
      eachLayer: (fn: (l: unknown) => void) => {
        fn({ options: { pane: "customPane" } });
        fn({ options: { pane: "overlayPane" } });
        fn({ options: {} });
      },
    };
    expect(layerPaneNamesOf(group as never)).toEqual(["customPane"]);
  });
});

describe("pane prefix naming convention", () => {
  it("fallback / canvas / label pane prefixes are hyphenated", () => {
    for (const prefix of [
      CONST.FALLBACK_PANE_PREFIX,
      CONST.CANVAS_PANE_PREFIX,
      "foliplus-label-",
    ]) {
      expect(prefix).toMatch(/^foliplus-[a-z]+-$/);
      expect(prefix).not.toContain("_");
    }
  });
});
