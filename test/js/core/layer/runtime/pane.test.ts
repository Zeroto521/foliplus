import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneManager, type PaneSpec } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";

// Mock L.svg — needed by PaneManager.ensurePane
beforeEach(() => {
  vi.clearAllMocks();
  window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
  window.L.stamp = vi.fn(obj => obj.__id ?? (obj.__id = ++count));
  window.L.Path = class {};
  window.L.Marker = class {};
  window.L.ImageOverlay = class {};
});
let count = 0;

/** The pane spec list `createLayers` derives from an ordered name list: the
 *  first name is the base pane, everything after it a `sub`, each one draw
 *  offset above the previous. */
const specs = (...names: string[]): PaneSpec[] =>
  names.map((name, i) => ({ role: i === 0 ? "base" : "sub", order: i, name }));

// Naming convention: DOM/CSS/named panes use hyphens.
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

// Map stub. Pane renderers live in Leaflet's own `_paneRenderers`, keyed by pane
// name — the single registry the adapter reads and writes (`getRendererFor`).
const makeMap = (
  panes: Record<string, HTMLElement>,
  renderers: Record<string, unknown> = {},
) => {
  const map = {
    getPane: vi.fn(name => panes[name] ?? null),
    // Real Leaflet registers the pane it creates in `_panes`; the stub does
    // too, so `ensurePane`'s create branch yields a pane this tree owns.
    createPane: vi.fn((name: string) => {
      panes[name] = document.createElement("div");
      document.body.appendChild(panes[name]);
      return panes[name];
    }),
    removeLayer: vi.fn(),
    hasLayer: vi.fn(() => true),
    _panes: panes,
    _paneRenderers: renderers,
  };
  return map;
};

/** Private-index peek for the destroy end state: the teardown contract needs
 *  the bookkeeping itself empty, and those indexes have no public reader. */
const internals = (pm: PaneManager) =>
  pm as unknown as {
    discoveryCache: Map<number, unknown>;
    childOwners: Map<number, number>;
    paneLedger: { size: number };
    generation: number;
  };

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

  it("discoverChildPanes filters out default panes", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = {
      options: { pane: "overlayPane" },
    };
    expect(pm.discoverChildPanes(layer)).toEqual([]);
  });

  it("sweepChildPanes drops entries no longer referenced", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("keep_label", "drop_label"));
    pm.sweepChildPanes([{ paneSpecs: specs("keep_label") }, {}, { paneSpecs: [] }]);
    expect(pm.childPaneSpecs.has("keep_label")).toBe(true);
    expect(pm.childPaneSpecs.has("drop_label")).toBe(false);
  });

  it("sweepChildPanes retires the lease of a pane no layer references", () => {
    // The spec record and the lease go out together. A name left leased by a
    // dead surface would be refused to every later surface that adopts the
    // same name the author still intends.
    const panes: Record<string, HTMLElement> = {};
    const pm = new PaneManager(makeMap(panes));
    pm.registerPaneSpecs(specs("keep_label", "drop_label"));
    pm.ensurePane("drop_label", false, "surface-a");
    pm.sweepChildPanes([{ paneSpecs: specs("keep_label") }]);
    expect(pm.childPaneSpecs.has("drop_label")).toBe(false);
    // The lease is gone too — the name is free for a new booking.
    expect(pm.canAcquirePane("drop_label", "surface-b")).toBe(true);
    expect(pm.ensurePane("drop_label", false, "surface-b").pane).toBe(panes.drop_label);
  });

  it("sweepChildPanes keeps a pane shared by multiple layers", () => {
    // Two layers both use "shared_label" — after sweeping, the pane must
    // stay because it's still referenced by at least one layer.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("shared_label"));
    pm.sweepChildPanes([
      { paneSpecs: specs("shared_label") },
      { paneSpecs: specs("shared_label") },
    ]);
    expect(pm.childPaneSpecs.has("shared_label")).toBe(true);
  });

  it("sweepChildPanes is a no-op when nothing is registered", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(() => pm.sweepChildPanes([{ paneSpecs: specs("phantom") }])).not.toThrow();
    expect(pm.childPaneSpecs.size).toBe(0);
  });

  it("forgetAllChildOwnership leaves rows recorded against another parent", () => {
    // The clearLayers delete point walks the index and drops only this
    // parent's rows: a child of a different group must keep its attribution,
    // or the next add to that group loses its O(1) claim and pays a
    // membership scan instead.
    const pm = new PaneManager(makeMap({}));
    const parentA = { options: {} };
    const parentB = { options: {} };
    const childA = { options: {} };
    const childB = { options: {} };
    pm.rememberChildOwnership(childA as never, parentA as never);
    pm.rememberChildOwnership(childB as never, parentB as never);

    pm.forgetAllChildOwnership(parentA as never);

    expect(pm.childOwnerOf(childA as never)).toBeUndefined();
    expect(pm.childOwnerOf(childB as never)).toBe(window.L.stamp(parentB as never));
  });

  it("registerPaneSpecs is idempotent", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("a", "b"));
    pm.registerPaneSpecs(specs("a", "b", "c"));
    pm.registerPaneSpecs(specs("a", "b")); // duplicate
    expect(pm.childPaneSpecs.size).toBe(3);
    expect(pm.childPaneSpecs.has("a")).toBe(true);
    expect(pm.childPaneSpecs.has("b")).toBe(true);
    expect(pm.childPaneSpecs.has("c")).toBe(true);
  });

  // ── Injection gate: name validation + role enum ────────────────
  // `PaneSpec.name` lands on the DOM as a Leaflet pane id and CSS class
  // (createPane does both). A third party passing a name outside
  // PANE_NAME_PATTERN would plant an id collision, a compound-selector
  // escape, or a script tag into the map container. Same for `role` —
  // anything outside the enum would silently price as "base" in z
  // arithmetic. Bad specs are skipped (with a warn), not thrown.

  it("registerPaneSpecs skips a spec with an empty name", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const map = { getPane: vi.fn(), createPane: vi.fn() };
      const pm = new PaneManager(map);
      pm.registerPaneSpecs(specs("")) as unknown; // empty string
      expect(pm.childPaneSpecs.size).toBe(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("registerPaneSpecs skips a spec with a non-string name", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const map = { getPane: vi.fn(), createPane: vi.fn() };
      const pm = new PaneManager(map);
      pm.registerPaneSpecs([{ role: "base", order: 0, name: 42 as unknown as string }]);
      expect(pm.childPaneSpecs.size).toBe(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("registerPaneSpecs skips a spec with a name outside PANE_NAME_PATTERN", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const map = { getPane: vi.fn(), createPane: vi.fn() };
      const pm = new PaneManager(map);
      pm.registerPaneSpecs(specs("x<script>"));
      expect(pm.childPaneSpecs.size).toBe(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("registerPaneSpecs accepts a name that satisfies PANE_NAME_PATTERN", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("valid-name_123", "another.valid"));
    // Hyphen and underscore are fine; the dot is not. Only the first survives.
    expect(pm.childPaneSpecs.size).toBe(1);
    expect(pm.childPaneSpecs.has("valid-name_123")).toBe(true);
  });

  it("registerPaneSpecs falls back to 'base' role for an unknown role value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const map = { getPane: vi.fn(), createPane: vi.fn() };
      const pm = new PaneManager(map);
      pm.registerPaneSpecs([
        { role: "unknown" as unknown as PaneSpec["role"], order: 0, name: "a" },
      ]);
      expect(pm.childPaneSpecs.size).toBe(1);
      expect(pm.childPaneSpecs.get("a")?.role).toBe("base");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("registerPaneSpecs accepts every legal role", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs([
      { role: "base", order: 0, name: "a" },
      { role: "sub", order: 1, name: "b" },
      { role: "label", order: 2, name: "c" },
      { role: "preview", order: 3, name: "d" },
    ]);
    expect(pm.childPaneSpecs.size).toBe(4);
    expect(pm.childPaneSpecs.get("a")?.role).toBe("base");
    expect(pm.childPaneSpecs.get("b")?.role).toBe("sub");
    expect(pm.childPaneSpecs.get("c")?.role).toBe("label");
    expect(pm.childPaneSpecs.get("d")?.role).toBe("preview");
  });

  it("registerPaneSpecs falls back to 'base' role for the internal shadow role", () => {
    // `shadow` is the role of the per-layer marker-shadow pane a
    // LayerSurface synthesizes. Letting a declaration name it would price
    // and move shadows the declaring layer does not own — the role stays out
    // of the declared vocabulary even though it is a member of PANE_ROLE.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const map = { getPane: vi.fn(), createPane: vi.fn() };
      const pm = new PaneManager(map);
      pm.registerPaneSpecs([{ role: "shadow" as const, order: 0, name: "s" }]);
      expect(pm.childPaneSpecs.size).toBe(1);
      expect(pm.childPaneSpecs.get("s")?.role).toBe("base");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("invalidateDiscoveryCache invalidates the discovery cache", () => {
    // invalidateDiscoveryCache bumps the generation: entries computed before
    // it are dropped on their next read rather than cleared eagerly. Assert via
    // the visible contract — a layer whose options changed in the gap comes
    // back with the new name, not the pre-invalidation cached value.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: { pane: "a" } } as unknown as L.Layer;
    expect(pm.discoverChildPanes(layer)).toEqual(["a"]);
    layer.options.pane = "b";
    expect(pm.discoverChildPanes(layer)).toEqual(["a"]);
    pm.invalidateDiscoveryCache();
    expect(pm.discoverChildPanes(layer)).toEqual(["b"]);
  });

  it("invalidateDiscoveryCache(id) keeps its signature and invalidates structure-wide", () => {
    // The stamp argument is retained for the stamp-only callers and ignored on
    // purpose: a repinned subtree can invalidate entries the caller holds no
    // reference to, while over-invalidating costs one extra `forEachLayer`
    // walk — never a wrong answer. `pinTree` uses the same generation bump,
    // so there is no per-node precise delete anywhere.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const a = { options: { pane: "a" } } as unknown as L.Layer;
    const b = { options: { pane: "b" } } as unknown as L.Layer;
    expect(pm.discoverChildPanes(a)).toEqual(["a"]);
    expect(pm.discoverChildPanes(b)).toEqual(["b"]);
    a.options.pane = "a2";
    b.options.pane = "b2";
    // Both still served from cache — the stamp argument is ignored.
    pm.invalidateDiscoveryCache(window.L.stamp({}));
    expect(pm.discoverChildPanes(a)).toEqual(["a2"]);
    expect(pm.discoverChildPanes(b)).toEqual(["b2"]);
  });

  it("discoverChildPanes answers nothing once past the depth cap", () => {
    // The cap is a parameter of a public method, so it is a contract: a caller
    // that already descended too far gets an empty answer instead of a walk.
    // The boundary itself (== cap) still walks.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: { pane: "ours" } } as unknown as L.Layer;
    const past = CONST.RECURSION.PANE_DEPTH + 1;
    expect(pm.discoverChildPanes(layer, past)).toEqual([]);
    expect(pm.discoverChildPanes(layer, CONST.RECURSION.PANE_DEPTH)).toEqual(["ours"]);
  });

  it("discoverChildPanes reuses the cache until invalidated", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: { pane: "foliplus-measure-graph" } };
    expect(pm.discoverChildPanes(layer)).toEqual(["foliplus-measure-graph"]);
    // Second call must hit the cache — the options change is ignored until invalidation
    layer.options.pane = "other_pane";
    expect(pm.discoverChildPanes(layer)).toEqual(["foliplus-measure-graph"]);
    // After an invalidation the new pane is observed
    pm.invalidateDiscoveryCache(window.L.stamp(layer));
    expect(pm.discoverChildPanes(layer)).toEqual(["other_pane"]);
  });

  it("keeps the discovery cache bounded, evicting the oldest entry", () => {
    // `L.stamp` is never reused, so an uncapped cache would grow with every
    // layer ever asked about and only shrink at teardown. Eviction is oldest-
    // first — the entry least likely to be asked again soon — and the cost of
    // the miss it causes is one extra `forEachLayer` walk, never a wrong answer.
    // Probe the cap behaviorally: after the cap-th+1 write the oldest entry
    // has been dropped, so its owner can now see its own mutation. The newest
    // entries are still served from cache, so their owners still cannot.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const cap = CONST.CACHE.PANE_DISCOVERY_ENTRIES;
    const layers: L.Layer[] = [];
    for (let i = 0; i < cap; i++) {
      const layer = { options: { pane: "custom" } } as unknown as L.Layer;
      layers.push(layer);
      pm.discoverChildPanes(layer);
    }
    const fresh = { options: { pane: "other" } } as unknown as L.Layer;
    pm.discoverChildPanes(fresh); // triggers the first eviction
    // The oldest entry was dropped — its owner now sees its mutation.
    layers[0].options.pane = "rebuilt";
    expect(pm.discoverChildPanes(layers[0])).toEqual(["rebuilt"]);
    // The newest entries are still cached — their mutations are invisible.
    layers[cap - 1].options.pane = "newer";
    expect(pm.discoverChildPanes(layers[cap - 1])).toEqual(["custom"]);
    expect(pm.discoverChildPanes(fresh)).toEqual(["other"]);
  });

  describe("pinTree", () => {
    const makePath = () => {
      const p = new window.L.Path();
      (p as unknown as { options: Record<string, unknown> }).options = {};
      return p as unknown as L.Path & { options: Record<string, unknown> };
    };

    const makeGroup = (children: L.Layer[]) =>
      ({
        options: {},
        eachLayer: (fn: (c: L.Layer) => void) => children.forEach(fn),
      }) as unknown as L.Layer;

    it("pins a Path leaf to both the pane and its renderer", () => {
      const renderer = { addTo: vi.fn() };
      const map = {
        getPane: vi.fn(() => document.createElement("div")),
        createPane: vi.fn(),
        _paneRenderers: { data: renderer },
      };
      const pm = new PaneManager(map);
      const path = makePath();
      pm.pinTree(path, "data");
      expect(path.options.pane).toBe("data");
      expect(path.options.renderer).toBe(renderer);
    });

    it("recurses into a group and pins every child path", () => {
      // A GeoJSON group handed to createLayers used to leave its child paths on
      // the map's default renderer, because only the top node got options.pane.
      // Leaflet ignores a group's pane for its children, so each child has to
      // carry it itself.
      const map = {
        getPane: vi.fn(() => document.createElement("div")),
        createPane: vi.fn(() => document.createElement("div")),
        _paneRenderers: {} as Record<string, unknown>,
      };
      const pm = new PaneManager(map);
      const children = [makePath(), makePath()];
      pm.pinTree(makeGroup(children), "data");
      for (const path of children) {
        expect(path.options.pane).toBe("data");
        expect(path.options.renderer).toBeDefined();
      }
    });

    it("pins a non-path leaf to the pane without a renderer", () => {
      const marker = { options: {} } as unknown as L.Layer & {
        options: Record<string, unknown>;
      };
      const map = {
        getPane: vi.fn(() => null),
        createPane: vi.fn(() => document.createElement("div")),
      };
      const pm = new PaneManager(map);
      pm.pinTree(marker, "data");
      expect(marker.options.pane).toBe("data");
      expect(marker.options.renderer).toBeUndefined();
    });

    it("invalidates the discovery cache for every node it pins", () => {
      const map = {
        getPane: vi.fn(() => null),
        createPane: vi.fn(() => document.createElement("div")),
      };
      const pm = new PaneManager(map);
      const child = { options: { pane: "old" } } as unknown as L.Layer;
      const group = {
        options: { pane: "old" },
        eachLayer: (fn: (c: L.Layer) => void) => fn(child),
      } as unknown as L.Layer;
      pm.pinTree(group, "new");
      expect(pm.discoverChildPanes(child)).toEqual(["new"]);
      expect(pm.discoverChildPanes(group)).toEqual(["new"]);
    });

    it("pinTree on one subtree invalidates the entries of every unrelated layer", () => {
      // Pre-fix gate for the generation counter: pinTree used to delete only
      // the entry for the node it pinned. If a caller pinned a subtree it
      // didn't own, entries for unrelated layers the caller held no reference
      // to could stay in the cache and serve stale pane names. Generation
      // bumping fixes that — pinTree's write is a full invalidation, and every
      // unrelated entry is dropped on its next read.
      const map = {
        getPane: vi.fn(() => null),
        createPane: vi.fn(() => document.createElement("div")),
      };
      const pm = new PaneManager(map);
      // Seed layer A's entry.
      const layerA = { options: { pane: "a" } } as unknown as L.Layer;
      expect(pm.discoverChildPanes(layerA)).toEqual(["a"]);
      // Pin an unrelated subtree; its options are already at the target pane,
      // so pinTree walks zero nodes it owns but still bumps the generation.
      const unrelated = { options: { pane: "b" } } as unknown as L.Layer;
      pm.pinTree(unrelated, "newb");
      // Mutate A and assert its next discovery reflects the mutation — on the
      // old per-node-delete policy the entry would have been served stale.
      layerA.options.pane = "a2";
      expect(pm.discoverChildPanes(layerA)).toEqual(["a2"]);
    });
  });

  it("ensureVector pins both renderer and pane on the layer", () => {
    // Contract test: both options.renderer and options.pane must be set on
    // the layer so a later setPane() cannot fall through to Leaflet's
    // default SVG renderer. This is the bug measure's preview stack had.
    const pane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // Ensure the renderer is cached before we call ensureVector, so we
    // exercise the pin path (not the create path).
    pm.ensurePane("p", true, "t");
    const layer = { options: {} as Record<string, unknown> } as unknown as L.Path;
    const pinned = pm.ensureVector(layer, "p");
    expect(pinned).toBeDefined();
    expect(layer.options.pane).toBe("p");
    expect(layer.options.renderer).toBe(pinned);
  });

  it("ensureVector still names the pane when no renderer can be built", () => {
    // `getRendererFor` degrades to null instead of throwing mid-map-operation.
    // The pane name must still be written: a Path with no renderer falls back
    // to Leaflet's own renderer *for that pane*, which is the right place to
    // be — and leaving `options.renderer` at a stale renderer would not be.
    const pane = document.createElement("div");
    const map = {
      getPane: vi.fn(() => pane),
      createPane: vi.fn(),
      _paneRenderers: {} as Record<string, unknown>,
    };
    window.L.svg = vi.fn(() => {
      throw new Error("no svg");
    });
    const pm = new PaneManager(map);
    const layer = {
      options: { renderer: { id: "stale" } } as Record<string, unknown>,
    } as unknown as L.Path;
    expect(pm.ensureVector(layer, "p")).toBeNull();
    expect(layer.options.pane).toBe("p");
    expect(layer.options.renderer).toBeUndefined();
  });

  // ── releasePane(..., true): the retirement that deletes the DOM ──

  it("releasePane detaches a pane this tree created and clears the renderer registry", () => {
    const renderer = { id: "r" };
    const map = makeMap({}, { "foliplus-canvas-heat": renderer });
    const pm = new PaneManager(map);
    pm.registerPaneSpecs(specs("foliplus-canvas-heat"));
    pm.ensurePane("foliplus-canvas-heat", false, "heat");
    const pane = map._panes["foliplus-canvas-heat"] as HTMLElement;
    pm.releasePane("foliplus-canvas-heat", "heat", true);
    expect(map.removeLayer).toHaveBeenCalledWith(renderer);
    expect(map._panes["foliplus-canvas-heat"]).toBeUndefined();
    expect(map._paneRenderers["foliplus-canvas-heat"]).toBeUndefined();
    expect(pane.parentNode).toBeNull();
    expect(pm.childPaneSpecs.has("foliplus-canvas-heat")).toBe(false);
  });

  it("ensurePane keeps created provenance across a same-owner re-book", () => {
    // The shape the canvas teardown hit: a face books its pane before its
    // surface does, and the surface's own `ensurePane` then finds the element
    // already on the map. Reading `created` as `false` there turned a pane
    // foliplus built into an adopted one, so the face's destroy retired the
    // lease and left the element on the map with nobody left to take it off.
    const pane = document.createElement("div");
    document.body.appendChild(pane);
    const panes: Record<string, HTMLElement> = {};
    const map = makeMap(panes, {});
    map.createPane = vi.fn((name: string) => {
      panes[name] = pane;
      return pane;
    });
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-canvas-heat", false, "face");
    pm.ensurePane("foliplus-canvas-heat", false, "face");
    pm.releasePane("foliplus-canvas-heat", "face", true);
    expect(pane.parentNode).toBeNull();
    expect(map._panes["foliplus-canvas-heat"]).toBeUndefined();
  });

  it("releasePane refuses to retire a pane the caller does not lease", () => {
    // The canvas teardown the lease model exists for: a face whose own pane
    // booking was refused still names a pane, and an unchecked destroy deleted
    // the other surface's carrier while its lease kept pointing at the detached
    // element. Nothing is destroyed here, and the rightful lease survives.
    const carrier = document.createElement("div");
    document.body.appendChild(carrier);
    const map = makeMap({ "foliplus-canvas-heat": carrier });
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-canvas-heat", false, "surface-a");
    pm.releasePane("foliplus-canvas-heat", "surface-b", true);
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map._panes["foliplus-canvas-heat"]).toBe(carrier);
    expect(carrier.parentNode).not.toBeNull();
    expect(pm.canAcquirePane("foliplus-canvas-heat", "surface-a")).toBe(true);
    expect(pm.canAcquirePane("foliplus-canvas-heat", "surface-b")).toBe(false);
  });

  it("releasePane retires an adopted pane without deleting its DOM", () => {
    // The element foliplus never created is somebody else's carrier: the lease
    // is dropped so the name can be booked again, the DOM is not.
    const adopted = document.createElement("div");
    document.body.appendChild(adopted);
    const map = makeMap({ "foliplus-canvas-heat": adopted });
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-canvas-heat", false, "surface-a");
    pm.releasePane("foliplus-canvas-heat", "surface-a", true);
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map._panes["foliplus-canvas-heat"]).toBe(adopted);
    expect(adopted.parentNode).not.toBeNull();
    // The lease is gone: a second surface can book the same name, onto the
    // element that is still on the map.
    expect(pm.ensurePane("foliplus-canvas-heat", false, "surface-b").pane).toBe(
      adopted,
    );
  });

  it("releasePane is a no-op for an unknown pane name", () => {
    const map = makeMap({});
    const pm = new PaneManager(map);
    expect(() => pm.releasePane("never-created", "heat", true)).not.toThrow();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("types `owner` as required, so a pane is never booked under its own name", () => {
    // No runtime assertion: this is a compile-time contract. `ensurePane` no
    // longer takes an optional owner, so omitting it is a type error instead
    // of a silent fall-back to the pane name — the "name is ownership" shape
    // B2 closed. `@ts-expect-error` fails `tsc` if the parameter ever loosens
    // back to `owner?`, which is exactly what this guards.
    const checkOwnerIsRequired = (pm: PaneManager): void => {
      // `needRenderer` supplied, `owner` explicitly `undefined` — so TS reports
      // the *owner* type (TS2345), not "too few arguments" (TS2554).
      // @ts-expect-error — `owner` is required.
      pm.ensurePane("focus-pane", false, undefined);
    };
    expect(typeof checkOwnerIsRequired).toBe("function");
  });

  it("releasePane drops the record of a renderer that is already off the map", () => {
    // The renderer can be gone from the map before teardown reaches here (a
    // tile layer's renderer-less pane, or someone else's removeLayer). Our
    // record still has to be dropped: a pane re-created under the same name
    // would otherwise inherit a renderer the old pane still owns.
    const renderer = { id: "r" };
    const map = makeMap({}, { "foliplus-canvas-heat": renderer });
    map.hasLayer = vi.fn(() => false);
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-canvas-heat", false, "heat");
    const pane = map._panes["foliplus-canvas-heat"] as HTMLElement;
    pm.releasePane("foliplus-canvas-heat", "heat", true);
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map._paneRenderers["foliplus-canvas-heat"]).toBeUndefined();
    expect(pane.parentNode).toBeNull();
  });

  it("releasePane leaves sibling panes alone", () => {
    const other = document.createElement("div");
    document.body.appendChild(other);
    const map = makeMap({ "foliplus-canvas-other": other });
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-canvas-heat", false, "heat");
    pm.releasePane("foliplus-canvas-heat", "heat", true);
    expect(map._panes["foliplus-canvas-heat"]).toBeUndefined();
    expect(map._panes["foliplus-canvas-other"]).toBe(other);
    expect(other.parentNode).not.toBeNull();
  });

  it("destroy clears the records but leaves the map DOM alone", () => {
    const pane = document.createElement("div");
    const map = makeMap({ "foliplus-pane-1": pane });
    const pm = new PaneManager(map);
    pm.discoverChildPanes({ options: { pane: "a" } } as unknown as L.Layer);
    pm.registerPaneSpecs(specs("foliplus-measure-label"));
    pm.destroy();
    expect(pm.childPaneSpecs.size).toBe(0);
    // LayerController.destroy() clears the registry without removing the
    // registered layers from the map — they are still live, so the pane DOM
    // must survive them.
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map._panes["foliplus-pane-1"]).toBe(pane);
  });

  it("destroy is idempotent and leaves every index empty", () => {
    const map = makeMap({ "foliplus-measure-graph": document.createElement("div") });
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-measure-graph", false, "measure");
    pm.registerPaneSpecs(specs("foliplus-measure-graph"));
    const child = {
      options: { pane: "foliplus-measure-graph" },
    } as unknown as L.Layer;
    const parent = {} as unknown as L.Layer;
    pm.rememberChildOwnership(child, parent);
    pm.discoverChildPanes(child);

    const before = internals(pm);
    expect(before.paneLedger.size).toBe(1);
    expect(before.childOwners.size).toBe(1);
    expect(before.discoveryCache.size).toBe(1);
    const generationBefore = before.generation;

    pm.destroy();

    // Destroy end state: every index the manager owns is empty, and the discovery
    // generation moved once so an earlier entry cannot be served.
    expect(pm.childPaneSpecs.size).toBe(0);
    expect(internals(pm).paneLedger.size).toBe(0);
    expect(internals(pm).childOwners.size).toBe(0);
    expect(internals(pm).discoveryCache.size).toBe(0);
    expect(internals(pm).generation).toBe(generationBefore + 1);
    expect(pm.childOwnerOf(child)).toBeUndefined();
    // No lease survived: the write gate refuses the name and a new claimant
    // can acquire it.
    expect(() => pm.assertOwnedPane("foliplus-measure-graph")).toThrow(/unclaimed/);
    expect(pm.canAcquirePane("foliplus-measure-graph", "other")).toBe(true);

    // Second destroy: no throw, no second generation bump, and the pane DOM is
    // still the map's (destroy never deletes it).
    expect(() => pm.destroy()).not.toThrow();
    expect(internals(pm).generation).toBe(generationBefore + 1);
    expect(map._panes["foliplus-measure-graph"]).toBeDefined();
  });

  it("clears a lease booked after destroy on the next destroy", () => {
    const panes: Record<string, HTMLElement> = {};
    const map = makeMap(panes);
    const pm = new PaneManager(map);
    pm.destroy();
    // Methods stay usable after destroy (this batch adds idempotency, not a
    // lifecycle guard) — and the next destroy still clears what that call
    // booked, so a terminal manager never strands a lease.
    pm.ensurePane("foliplus-canvas-late", false, "late");
    expect(internals(pm).paneLedger.size).toBe(1);

    pm.destroy();

    expect(internals(pm).paneLedger.size).toBe(0);
    expect(pm.canAcquirePane("foliplus-canvas-late", "other")).toBe(true);
  });

  // ── pinLateContent (the pin primitive LayerSurface calls for late content) ──

  it("pinLateContent is a no-op for empty input", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(() => pm.pinLateContent([])).not.toThrow();
  });

  it("pinLateContent moves path nodes into the target pane", () => {
    const paneEl = document.createElement("div");
    const container = document.createElement("div");
    const path = document.createElement("path");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = {
      getElement: () => path,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Path());
    const renderer = { _container: container };
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(layer.options.pane).toBe("foliplus-measure-graph");
    expect(path.parentNode).toBe(container);
  });

  it("pinLateContent recurses through LayerGroup subtrees", () => {
    const paneEl = document.createElement("div");
    const container = document.createElement("div");
    const childPath = document.createElement("path");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const child = {
      getElement: () => childPath,
      options: {} as Record<string, unknown>,
    };
    Object.setPrototypeOf(child, new window.L.Path());
    const parent = {
      eachLayer: (cb: (c: unknown) => void) => cb(child),
      options: {},
    };
    const renderer = { _container: container };
    pm.pinLateContent([
      { layer: parent, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(child.options.pane).toBe("foliplus-measure-graph");
    expect(childPath.parentNode).toBe(container);
  });

  it("pinLateContent moves marker icons into the pane", () => {
    const paneEl = document.createElement("div");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());
    const renderer = { _container: document.createElement("div") };
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(icon.parentNode).toBe(paneEl);
  });

  it("pinLateContent batches every marker of one pane into a single append", () => {
    // The second marker against the same target pane is the path where the
    // per-pane group already exists — and it is what proves the batch appends
    // both icons (not just the last one) instead of replacing the first.
    const paneEl = document.createElement("div");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };
    const markers = [0, 1].map(() => {
      const icon = document.createElement("img");
      const shadow = document.createElement("img");
      const layer = {
        getElement: () => icon,
        _shadow: shadow,
        options: {},
        eachLayer: undefined,
      };
      Object.setPrototypeOf(layer, new window.L.Marker());
      return { layer, icon, shadow };
    });
    pm.pinLateContent(
      markers.map(({ layer }) => ({
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        owner: "test",
      })),
    );
    expect(Array.from(paneEl.children)).toEqual([markers[0].icon, markers[1].icon]);
  });

  it("pinLateContent is idempotent for markers already in the target pane", () => {
    // A reconcile re-runs this after every content change, so a node that is
    // already where it belongs must not be re-appended — appending a node that
    // is already a child re-orders it. A marker with no icon element yet has
    // to survive the same pass.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const icon = document.createElement("img");
    paneEl.appendChild(icon);
    const inPlace = {
      getElement: () => icon,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(inPlace, new window.L.Marker());

    const bareIcon = document.createElement("img");
    const newIcon = {
      getElement: () => bareIcon,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(newIcon, new window.L.Marker());

    pm.pinLateContent([
      { layer: inPlace, paneName: "foliplus-measure-graph", renderer, owner: "test" },
      { layer: newIcon, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([icon, bareIcon]);
  });

  it("pinLateContent skips a null icon element", () => {
    // A marker whose icon has not yet been created (e.g. before it joins the
    // map) must not push a null element into the group.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => null,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([]);
  });

  it("pinLateContent moves the marker shadow into the layer's shadow pane", () => {
    // The old design kept the shadow in Leaflet's shared shadowPane (z=500)
    // and leaned on the pane ladder for icon-over-shadow; that left the
    // shadow outside every pane write (opacity, focus) and forced the
    // global `.leaflet-shadow-pane { visibility: hidden }` focus patch. The
    // shadow now moves into the surface's own shadow pane — one step below
    // the base pane — which restores "write the panes, reach the whole
    // layer" without a DOM-order dependency (icons carry an inline z-index
    // that goes negative near the viewport top).
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const sharedShadowPane = document.createElement("div");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-measure-graph" ? paneEl : shadowPaneEl,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // The surface books its shadow pane before pinning into it — the pin only
    // writes `options.shadowPane` for a lease it still holds.
    pm.ensurePane("foliplus-measure-graph-shadow", false, "measure");
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      {
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        shadowPaneName: "foliplus-measure-graph-shadow",
        owner: "measure",
      },
    ]);

    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(sharedShadowPane.children).toHaveLength(0);
    // The options write is what keeps a later `setIcon` re-creation inside
    // the layer's pane: Leaflet re-reads `options.shadowPane` in `_initIcon`.
    expect(layer.options.shadowPane).toBe("foliplus-measure-graph-shadow");

    // Second call: idempotent — both elements already where they belong, so
    // a reconcile re-run must not re-append (a re-append re-orders).
    pm.pinLateContent([
      {
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        shadowPaneName: "foliplus-measure-graph-shadow",
        owner: "measure",
      },
    ]);
    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(Array.from(shadowPaneEl.children)).toEqual([shadow]);
  });

  it("pinLateContent leaves the shadow in shadowPane when no shadow pane is declared", () => {
    // Declared-pane surfaces do not synthesize a shadow pane, so they pass no
    // `shadowPaneName` — the pin must not invent a destination for the shadow
    // (dropping it into the base pane would put it above the icons' pane
    // ladder, and into a pane whose styles the surface only partially owns).
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const shadowPane = document.createElement("div");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    shadowPane.appendChild(shadow);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPane);
    expect(layer.options.shadowPane).toBeUndefined();
  });

  it("pinLateContent moves a GridLayer's container into the target pane", () => {
    // Tile basemaps are GridLayers: Leaflet appends their container to
    // `options.pane` once at addLayer, so rewriting options.pane alone never
    // moves the visible tiles. The pin must physically relocate the container
    // — otherwise every tile stays in the shared tilePane (z fixed at 200)
    // and base-basemap reorder cannot change what the user sees.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    container.className = "leaflet-layer";
    const layer = {
      getContainer: () => container,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(container.parentNode).toBe(paneEl);
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent moves an ImageOverlay as the first child of its pane group", () => {
    // The first family into a pane creates the group; the image lands alone.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const overlayPane = document.createElement("div");
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? paneEl : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };
    const image = document.createElement("img");
    overlayPane.appendChild(image);
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([image]);
  });

  it("pinLateContent moves an ImageOverlay's image into the target pane", () => {
    // ImageOverlay appends its <img> to `options.pane` once at addLayer; an
    // image that joined the map before the pin sits in the shared
    // `overlayPane`, invisible to the surface's z ladder and to every
    // pane-scoped focus rule (setZ writes panes, not the layer). Symmetric
    // with the GridLayer container branch: physically relocate the image.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const overlayPane = document.createElement("div");
    overlayPane.className = "leaflet-overlay-pane";
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? paneEl : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const image = document.createElement("img");
    overlayPane.appendChild(image);
    const layer = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(image.parentNode).toBe(paneEl);
    expect(layer.options.pane).toBe("foliplus-pane-1");
    // Idempotent: a reconcile re-run must not re-append the image.
    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);
    expect(Array.from(paneEl.children)).toEqual([image]);
  });

  it("assertOwnedPane refuses Leaflet's shared panes", () => {
    // A layer-style write on a shared pane would fade/lift/class every other
    // layer on the map — the exact pollution the write gate exists to stop.
    const pm = new PaneManager({ getPane: vi.fn(), createPane: vi.fn() });
    for (const shared of [
      "markerPane",
      "shadowPane",
      "overlayPane",
      "tilePane",
      "mapPane",
    ]) {
      expect(() => pm.assertOwnedPane(shared)).toThrow(/shared pane/);
    }
  });

  it("registerPaneSpecs rejects a spec that names a shared pane", () => {
    // Same degradation as the injection gate: adopting a shared pane would
    // route carrier writes onto a pane every layer draws into.
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    pm.registerPaneSpecs([
      { name: "markerPane", role: "base", order: 0 },
      { name: "foliplus-graph", role: "base", order: 0 },
    ] as PaneSpec[]);
    expect(pm.childPaneSpecs.has("markerPane")).toBe(false);
    expect(pm.childPaneSpecs.has("foliplus-graph")).toBe(true);
  });

  it("assertOwnedPane allows panes a surface claimed, not bare custom names", () => {
    // A claim on file is the ownership proof: a name outside the shared list
    // but never claimed could be another surface's (or a caller's) pane, and
    // writing it would co-write their content. `foliplus-pane-*` is the
    // surface's own synthesized carrier — one pane per layer — so it stays
    // writable once claimed; `isDefaultPane` answering true for the family
    // (discovery excludes it) must not leak into this gate either way.
    const pm = new PaneManager({
      getPane: vi.fn(),
      createPane: vi.fn(() => document.createElement("div")),
    });
    expect(() => pm.assertOwnedPane(`${CONST.FALLBACK_PANE_PREFIX}24`)).toThrow(
      /unclaimed pane/,
    );
    pm.ensurePane(`${CONST.FALLBACK_PANE_PREFIX}24`, false, "surface-a");
    expect(() => pm.assertOwnedPane(`${CONST.FALLBACK_PANE_PREFIX}24`)).not.toThrow();
    expect(() => pm.assertOwnedPane("foliplus-canvas-heatmap")).toThrow(
      /unclaimed pane/,
    );
    pm.ensurePane("foliplus-canvas-heatmap", false, "surface-b");
    expect(() => pm.assertOwnedPane("foliplus-canvas-heatmap")).not.toThrow();
  });

  it("canAcquirePane lets a surface re-check its own lease (the matches flow)", () => {
    // Re-registering the same surface constructs a second face that re-checks
    // the same declaration — that must read as "mine", not as a collision.
    const pm = new PaneManager({
      getPane: vi.fn(),
      createPane: vi.fn(() => document.createElement("div")),
    });
    pm.ensurePane("foliplus-pane-7", false, "surface-a");
    expect(pm.canAcquirePane("foliplus-pane-7", "surface-a")).toBe(true);
    expect(pm.canAcquirePane("foliplus-pane-7", "surface-b")).toBe(false);
    expect(pm.canAcquirePane("foliplus-pane-7", "foliplus-pane-7")).toBe(false);
  });

  it("ensurePane refuses acquire from a second surface and returns null", () => {
    // The lease is identity-checked: surface-b's ensurePane on surface-a's
    // pane answers null (and books nothing) instead of handing back the same
    // element to co-write.
    const map = {
      getPane: vi.fn(),
      createPane: vi.fn(() => document.createElement("div")),
    };
    const pm = new PaneManager(map);
    const first = pm.ensurePane("foliplus-pane-9", false, "surface-a");
    expect(first.pane).not.toBeNull();
    const second = pm.ensurePane("foliplus-pane-9", false, "surface-b");
    expect(second.pane).toBeNull();
  });

  it("canAcquirePane refuses a pre-built pane that already paints content", () => {
    // Being the first foliplus caller is NOT ownership: a pane carrying
    // foreign DOM is somebody else's carrier, and adopting it would restyle
    // (class/z/focus) and export their pixels. An EMPTY pre-built pane is
    // the caller preparing for its layer — provably exclusive while empty.
    const foreignPane = document.createElement("div");
    foreignPane.appendChild(document.createElement("img"));
    const emptyPane = document.createElement("div");
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foreign" ? foreignPane : name === "empty" ? emptyPane : null,
      ),
      createPane: vi.fn(() => document.createElement("div")),
    };
    const pm = new PaneManager(map);
    expect(pm.canAcquirePane("foreign", "surface-a")).toBe(false);
    expect(pm.canAcquirePane("empty", "surface-a")).toBe(true);
    const refused = pm.ensurePane("foreign", false, "surface-a");
    expect(refused.pane).toBeNull();
    // Nothing was restyled or leased: no class, no claim.
    expect(foreignPane.classList.contains("foliplus-layer-pane")).toBe(false);
  });

  it("releasePane retires the lease and deletes only foliplus-created DOM", () => {
    const adopted = document.createElement("div");
    document.body.append(adopted);
    const createdEls: HTMLElement[] = [];
    const map = {
      getPane: vi.fn((name: string) =>
        name === "declared"
          ? adopted
          : (createdEls.find(el => el.dataset.pane === name) ?? null),
      ),
      createPane: vi.fn((name: string) => {
        const el = document.createElement("div");
        el.dataset.pane = name;
        document.body.append(el);
        createdEls.push(el);
        return el;
      }),
      hasLayer: vi.fn(() => false),
    };
    const pm = new PaneManager(map);
    // "synth" does not exist yet — foliplus creates it (created: true).
    // "declared" is pre-built and adopted (created: false).
    pm.ensurePane("synth", false, "surface-a");
    pm.ensurePane("declared", false, "surface-a");
    expect(pm.canAcquirePane("synth", "surface-b")).toBe(false);

    pm.releasePane("declared", "surface-a", false);
    pm.releasePane("synth", "surface-a", true);

    // Both leases retired; only the foliplus-created element was removed.
    expect(pm.canAcquirePane("declared", "surface-b")).toBe(true);
    expect(pm.canAcquirePane("synth", "surface-b")).toBe(true);
    for (const el of createdEls) expect(el.isConnected).toBe(false);
    expect(adopted.isConnected).toBe(true);
  });

  it("pinLateContent is idempotent for a GridLayer already in the target pane", () => {
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    paneEl.appendChild(container);
    const layer = {
      getContainer: () => container,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    // Not re-appended: appending an existing child re-orders it.
    expect(Array.from(paneEl.children)).toEqual([container]);
  });

  it("pinLateContent tolerates a GridLayer without getContainer", () => {
    // Leaflet mocks that strip the GridLayer implementation have no
    // getContainer; the pin must fall through without moving anything or
    // throwing, while still marking the layer handled.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = { options: {} as Record<string, unknown>, eachLayer: undefined };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateShadows moves only marker shadows and writes options.shadowPane", () => {
    // The declared-container sweep: icons and paths keep their declarer's
    // pane assignment — only the shadows are reclaimed for the layer's own
    // shadow pane, and `options.shadowPane` keeps a later setIcon inside.
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const iconPaneEl = document.createElement("div");
    document.body.appendChild(iconPaneEl);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const sharedShadowPane = document.createElement("div");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-graph-shadow" ? shadowPaneEl : iconPaneEl,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // The sweep runs for the surface that booked the shadow pane.
    pm.ensurePane("foliplus-graph-shadow", false, "graph");

    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph");

    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(sharedShadowPane.children).toHaveLength(0);
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    // Idempotent: a reconcile re-run must not re-append the shadow.
    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph");
    expect(Array.from(shadowPaneEl.children)).toEqual([shadow]);
  });

  it("pinLateShadows walks a mixed tree and touches only markers", () => {
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const map = {
      getPane: vi.fn(() => shadowPaneEl),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-graph-shadow", false, "graph");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const path = {
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(path, new window.L.Path());
    const group = {
      options: {},
      eachLayer: (cb: (l: unknown) => void) => {
        cb(path);
        cb(marker);
      },
    };

    pm.pinLateShadows(group as never, "foliplus-graph-shadow", "graph");

    // The path leaf answers the walk but takes no shadow write; the marker's
    // shadow moved.
    expect(path.options.shadowPane).toBeUndefined();
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    expect(shadow.parentNode).toBe(shadowPaneEl);
  });

  it("pinLateShadows skips a null shadow pane name or a missing pane", () => {
    const map = { getPane: vi.fn(() => null), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(() =>
      pm.pinLateShadows({ options: {} } as never, null, "graph"),
    ).not.toThrow();
    expect(() =>
      pm.pinLateShadows({ options: {} } as never, "gone-shadow", "graph"),
    ).not.toThrow();
  });

  it("pinLateShadows skips a leased shadow pane whose element left the map", () => {
    // The lease can outlive the element (a pane removed underneath us). The
    // move must not guess a destination: it returns like the missing-name
    // case, and leaves `options.shadowPane` unwritten.
    const panes: Record<string, HTMLElement> = {};
    const pm = new PaneManager(makeMap(panes));
    pm.ensurePane("foliplus-graph-shadow", false, "graph");
    const marker = {
      getElement: () => null,
      _shadow: document.createElement("img"),
      options: {} as Record<string, unknown>,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    // Keep the lease, drop the element: `getPane` now answers null while
    // `leasedBy` still confirms the booking.
    delete panes["foliplus-graph-shadow"];

    expect(() =>
      pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph"),
    ).not.toThrow();
    expect(marker.options.shadowPane).toBeUndefined();
  });

  it("pinLateShadows refuses a shadow pane another surface holds the lease on", () => {
    // A name is not ownership. If surface-a holds the shadow pane's lease,
    // surface-b's sweep must neither write `options.shadowPane` nor move a
    // shadow in: that write would migrate every one of b's marker shadows
    // into a's pane, which no pane write of b's could then reach back.
    const foreignPaneEl = document.createElement("div");
    document.body.appendChild(foreignPaneEl);
    const map = {
      getPane: vi.fn(() => foreignPaneEl),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-graph-shadow", false, "surface-a");

    const shadow = document.createElement("img");
    const marker = {
      getElement: () => document.createElement("img"),
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "surface-b");

    expect(marker.options.shadowPane).toBeUndefined();
    expect(foreignPaneEl.children).toHaveLength(0);
    // The holder still writes.
    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "surface-a");
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    expect(foreignPaneEl.children).toHaveLength(1);
  });

  it("pinLateContent skips the shadow pin when the shadow pane is not ours", () => {
    const paneEl = document.createElement("div");
    const foreignShadowPaneEl = document.createElement("div");
    const sharedShadowPane = document.createElement("div");
    document.body.appendChild(paneEl);
    document.body.appendChild(foreignShadowPaneEl);
    document.body.appendChild(sharedShadowPane);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1"
          ? paneEl
          : name === "foliplus-pane-1-shadow"
            ? foreignShadowPaneEl
            : null,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // Held by another surface: no adoption, no lease for surface-b.
    pm.ensurePane("foliplus-pane-1-shadow", false, "surface-a");
    const renderer = { _container: document.createElement("div") };
    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateContent([
      {
        layer: marker,
        paneName: "foliplus-pane-1",
        renderer,
        shadowPaneName: "foliplus-pane-1-shadow",
        owner: "surface-b",
      },
    ]);

    // The icon still lands in the pane we do own ...
    expect(icon.parentNode).toBe(paneEl);
    // ... but the shadow write is refused, so the shadow stays where Leaflet
    // put it and no option points at a foreign pane.
    expect(marker.options.shadowPane).toBeUndefined();
    expect(shadow.parentNode).toBe(sharedShadowPane);
    expect(foreignShadowPaneEl.children).toHaveLength(0);
  });

  it("pinLateContent skips the DOM moves when the pane element is missing", () => {
    // A pane name that resolves to nothing (a destroyed pane, a mock): the
    // options write still marks the layer handled — the pane contract is
    // decided before the layer joins the map, so the DOM move is a no-op —
    // and every element branch (icon, shadow, image) must fall through
    // without a null parent landing in the batch.
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const image = document.createElement("img");
    const overlayPane = document.createElement("div");
    overlayPane.appendChild(image);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? null : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    expect(() =>
      pm.pinLateContent([
        {
          layer: marker,
          paneName: "foliplus-pane-1",
          renderer,
          shadowPaneName: "x",
          owner: "surface-1",
        },
        { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(marker.options.pane).toBe("foliplus-pane-1");
    expect(overlay.options.pane).toBe("foliplus-pane-1");
    expect(icon.parentNode).toBeNull();
    expect(shadow.parentNode).toBeNull();
    // The image stays where Leaflet put it — there is nowhere to move it to.
    expect(image.parentNode).toBe(overlayPane);
  });

  it("releasePane refuses a release from a surface that does not hold the lease", () => {
    const map = {
      getPane: vi.fn(),
      createPane: vi.fn(() => document.createElement("div")),
      hasLayer: vi.fn(() => false),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-pane-11", false, "surface-a");
    pm.releasePane("foliplus-pane-11", "intruder", true);
    // The lease survives: surface-a still holds it, surface-b still refused.
    expect(pm.canAcquirePane("foliplus-pane-11", "surface-a")).toBe(true);
    expect(pm.canAcquirePane("foliplus-pane-11", "surface-b")).toBe(false);
  });

  it("pinLateContent moves an ImageOverlay after markers of the same pane", () => {
    // The second family against one pane hits the existing markerGroups
    // entry: the image appends after the icons instead of replacing them.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const icon = document.createElement("img");
    const marker = {
      getElement: () => icon,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const image = document.createElement("img");
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer: marker, paneName: "foliplus-pane-1", renderer, owner: "test" },
      { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([icon, image]);
  });

  it("pinLateContent batches two GridLayers of one pane into a single append", () => {
    // The second GridLayer against the same target pane hits the already-
    // existing group (`markerGroups.has` true) and appends after the first.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const c1 = document.createElement("div");
    const c2 = document.createElement("div");
    const mk = (container: HTMLElement) => {
      const layer = {
        getContainer: () => container,
        options: {},
        eachLayer: undefined,
      };
      Object.setPrototypeOf(layer, new window.L.GridLayer());
      return layer;
    };

    pm.pinLateContent([
      { layer: mk(c1), paneName: "foliplus-pane-1", renderer, owner: "test" },
      { layer: mk(c2), paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([c1, c2]);
  });

  it("pinLateContent skips the GridLayer move when the target pane is missing", () => {
    // getPane can return null for a pane name the registry still reports —
    // the GridLayer branch's `paneEl &&` guard short-circuits and nothing
    // moves, but the layer is still marked handled.
    const map = { getPane: vi.fn(() => null), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    const layer = {
      getContainer: () => container,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent skips the GridLayer move when getContainer returns null", () => {
    // A GridLayer whose container was torn down before the pin runs: the
    // `tileContainer &&` guard falls through, no throw.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getContainer: () => null,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent skips layers without a paneName", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: {}, eachLayer: undefined };
    expect(() =>
      pm.pinLateContent([{ layer, paneName: null, renderer: null, owner: "test" }]),
    ).not.toThrow();
  });

  it("pinLateContent marks a layer handled even when the renderer container is missing", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: {} as Record<string, unknown>, eachLayer: undefined };
    // A null renderer (e.g. tile layers with a paneName) previously skipped the
    // whole layer without setting options.pane, so a dirty surface
    // re-queued it on every reconcile. The options must still be marked handled.
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer: null, owner: "test" },
    ]);
    expect(layer.options.pane).toBe("foliplus-measure-graph");
  });
});

describe("dual map isolation", () => {
  // The core/layer foundation must be safe under concurrent multi-map
  // rendering. Every piece of state (paneSpecs, the discovery memo, the
  // instance itself) is per-instance — no module-level singleton is
  // allowed to bleed panes from one map into another. These tests pin
  // that invariant: two independently-constructed instances on two
  // independently-constructed maps stay fully independent.

  it("two independent PaneManager instances do not share childPaneSpecs", () => {
    const mapA = { getPane: vi.fn(), createPane: vi.fn() };
    const mapB = { getPane: vi.fn(), createPane: vi.fn() };
    const pmA = new PaneManager(mapA);
    const pmB = new PaneManager(mapB);
    pmA.registerPaneSpecs(specs("a-only"));
    pmB.registerPaneSpecs(specs("b-only"));
    expect(pmA.childPaneSpecs.has("a-only")).toBe(true);
    expect(pmA.childPaneSpecs.has("b-only")).toBe(false);
    expect(pmB.childPaneSpecs.has("a-only")).toBe(false);
    expect(pmB.childPaneSpecs.has("b-only")).toBe(true);
  });

  it("sweepChildPanes on one instance does not affect the other", () => {
    const mapA = { getPane: vi.fn(), createPane: vi.fn() };
    const mapB = { getPane: vi.fn(), createPane: vi.fn() };
    const pmA = new PaneManager(mapA);
    const pmB = new PaneManager(mapB);
    pmA.registerPaneSpecs(specs("shared", "dropped"));
    pmB.registerPaneSpecs(specs("shared", "kept"));
    // Sweep A so "dropped" is gone; B keeps both because "shared" is still
    // referenced and "kept" was never swept.
    pmA.sweepChildPanes([{ paneSpecs: specs("shared") }]);
    expect(pmA.childPaneSpecs.has("dropped")).toBe(false);
    expect(pmA.childPaneSpecs.has("shared")).toBe(true);
    expect(pmB.childPaneSpecs.has("shared")).toBe(true);
    expect(pmB.childPaneSpecs.has("kept")).toBe(true);
  });

  it("cache invalidation on one instance does not touch the other", () => {
    const mapA = { getPane: vi.fn(), createPane: vi.fn() };
    const mapB = { getPane: vi.fn(), createPane: vi.fn() };
    const pmA = new PaneManager(mapA);
    const pmB = new PaneManager(mapB);
    const layer = { options: { pane: "custom" } } as unknown as L.Layer;
    expect(pmA.discoverChildPanes(layer)).toEqual(["custom"]);
    expect(pmB.discoverChildPanes(layer)).toEqual(["custom"]);
    // Both caches keyed by the same layer stamp — invalidate only A's. B
    // must keep serving its own cached entry even though the layer's options
    // move in the gap.
    pmA.invalidateDiscoveryCache(L.stamp(layer));
    layer.options.pane = "changed";
    expect(pmA.discoverChildPanes(layer)).toEqual(["changed"]);
    expect(pmB.discoverChildPanes(layer)).toEqual(["custom"]);
  });
});

describe("pane ownership book", () => {
  it("never reads its own CSS class back as a title deed", () => {
    // A stamped element left by a retired manager: the class is a style
    // token, the fresh manager's ledger book is empty, so the pane is foreign
    // and must not be adopted (that adoption is the DOM readback the book
    // replaces).
    const stamped = document.createElement("div");
    stamped.classList.add("foliplus-layer-pane");
    stamped.appendChild(document.createElement("img"));
    const map = {
      getPane: vi.fn(() => stamped),
      createPane: vi.fn(() => document.createElement("div")),
    };
    const pm = new PaneManager(map);

    expect(pm.canAcquirePane("foliplus-canvas-legacy", "surface-a")).toBe(false);
    expect(pm.ensurePane("foliplus-canvas-legacy", false, "surface-a").pane).toBeNull();
  });

  it("keeps a released pane ours on the element book, and retires the book on destroy", () => {
    const element = document.createElement("div");
    const map = {
      getPane: vi.fn((name: string) => (name === "mine" ? element : null)),
      createPane: vi.fn(() => element),
    };
    const pm = new PaneManager(map);
    expect(pm.ensurePane("mine", false, "surface-a").pane).toBe(element);

    // A surface released the lease without deleting the DOM (an adopted or
    // declared pane outlives its surface): the element stays ours, so the
    // next surface re-adopts it instead of seeing foreign content.
    element.appendChild(document.createElement("svg"));
    pm.releasePane("mine", "surface-a", false);

    expect(pm.canAcquirePane("mine", "surface-b")).toBe(true);
    expect(pm.ensurePane("mine", false, "surface-b").pane).toBe(element);

    // Teardown retires the element book with the leases: the leftover stamped
    // element is foreign to any later manager.
    pm.destroy();

    expect(pm.canAcquirePane("mine", "surface-c")).toBe(false);
  });
});
