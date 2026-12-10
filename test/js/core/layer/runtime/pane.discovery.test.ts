import { makeMap, resetLeafletMocks, specs } from "./pane.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneManager, type PaneSpec } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";

beforeEach(resetLeafletMocks);

describe("PaneManager", () => {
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
});
