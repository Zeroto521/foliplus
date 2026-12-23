import { internals, makeMap, resetLeafletMocks, specs } from "./pane.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneManager, type PaneSpec } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";

beforeEach(resetLeafletMocks);

describe("PaneManager", () => {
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
    // the pane lease fixed. `@ts-expect-error` fails `tsc` if the parameter ever loosens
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
      expect(() => pm.assertOwnedPane(shared)).toThrow(
        /^\[PaneManager\] refusing a layer-style write on shared pane/,
      );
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
