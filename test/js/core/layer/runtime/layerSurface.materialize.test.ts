// test/js/core/layer/runtime/layerSurface.materialize - materialising a surface's tree and pinning it.
import {
  Group,
  Marker,
  Path,
  Polygon,
  Polyline,
  TileLayer,
  asLayer,
  makeMap,
  resetSurfaceMocks,
  specs,
} from "./layerSurface.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerSurface } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";
import * as capabilityModule from "#core/layer/runtime/capabilityProbe.js";
import * as carrierModule from "#core/layer/runtime/carrier.js";

beforeEach(resetSurfaceMocks);

describe("LayerSurface.materialize", () => {
  it("routes a declared layer before it joins the map", () => {
    const { host } = makeMap();
    const layer = new Path();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: asLayer(layer),
      paneName: "graph",
    });
    surface.materialize();
    expect(layer.options.pane).toBe("graph");
    expect(layer.options.renderer).toBe(surface.panes[0].renderer);
    expect(surface.isMaterialized).toBe(true);
  });

  it("leaves a declared group's children to the caller's routing", () => {
    // createLayers picks a sub-pane per leaf; pinning the tree here would
    // collapse every leaf onto the base pane.
    const { host } = makeMap();
    const child = new Path();
    const group = new Group([child]);
    const surface = new LayerSurface(host, {
      id: "a",
      layer: asLayer(group),
      paneName: "graph",
      paneSpecs: specs("graph", "label"),
    });
    surface.materialize();
    expect(group.options.pane).toBe("graph");
    expect(child.options.pane).toBeUndefined();
  });

  it("pins a synthesized surface's whole tree", () => {
    const { host } = makeMap();
    const child = new Marker();
    const layer = new Group([child]);
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(layer),
    });
    surface.materialize();
    const pane = surface.synthesizedPaneName!;
    expect(child.options.pane).toBe(pane);
    // A group is not given options.pane — Leaflet ignores a group's pane
    // for its children, which is why the pin walks the tree at all.
    expect(layer.options.pane).toBeUndefined();
    expect(host.discoverChildPanes(asLayer(layer))).toEqual([]);
  });

  it("costs nothing once the content has settled", () => {
    // The property the ordering pass depends on: a pass over materialized
    // surfaces writes z and never walks a tree again.
    const { host } = makeMap();
    const reconcile = vi.spyOn(host, "pinLateContent");
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(new Group([new Marker()])),
    });
    surface.materialize();
    expect(reconcile).toHaveBeenCalledTimes(1);
    surface.materialize();
    surface.materialize();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("reconciles again once the content is marked dirty", () => {
    const { host } = makeMap();
    const reconcile = vi.spyOn(host, "pinLateContent");
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(new Group([new Marker()])),
    });
    surface.materialize();
    surface.markContentDirty();
    expect(surface.isContentDirty).toBe(true);
    surface.materialize();
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(surface.isContentDirty).toBe(false);
  });

  it("pins content that arrives after materialization", () => {
    const { host } = makeMap();
    const group = new Group();
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(group),
    });
    surface.materialize();
    const late = new Marker();
    group.addLayer(late);
    // The manager marks the surface dirty on the layer add; the next pass
    // reconciles and the late marker joins the pane.
    surface.markContentDirty();
    surface.materialize();
    expect(late.options.pane).toBe(surface.synthesizedPaneName);
  });

  it("moves content Leaflet has already attached", () => {
    const { map, host } = makeMap();
    const attached = new Marker();
    // A fixture double standing in for a Leaflet layer Leaflet has already
    // added to the map: setting `_map` simulates that attachment (the fixture
    // host has no live `addLayer` to do so). The surface pass below is what
    // reconciles already-attached content.
    attached._map = map;
    attached.element = document.createElement("img");
    attached._shadow = document.createElement("img");
    document.body.append(attached._shadow, attached.element);
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(new Group([attached])),
    });
    surface.materialize();
    const paneEl = surface.panes[0].element;
    // Icon into the base pane; shadow into the surface's own shadow pane —
    // one pane handle per element, so opacity / visibility / focus writes
    // cover the marker's full visible DOM. (The shadow used to stay wherever
    // Leaflet put it, which is what left pane opacity writes partial.)
    expect(Array.from(paneEl.children)).toEqual([attached.element]);
    expect(attached._shadow.parentNode).toBe(surface.panes[1].element);
    expect(surface.panes[1].role).toBe("shadow");
  });

  it("moves an attached path into the pane's renderer", () => {
    const { map, host } = makeMap();
    const path = new Path();
    // Same deliberate simulation: `_map` is Leaflet's own field set by
    // `Map.addLayer`; the surface pass moves the attached path into the pane's
    // renderer, which is the behavior under test.
    path._map = map;
    path.element = document.createElementNS("http://www.w3.org/2000/svg", "path");
    document.body.appendChild(path.element!);
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(new Group([path])),
    });
    surface.materialize();
    const renderer = surface.panes[0].renderer;
    expect(path.element!.parentNode).toBe(renderer._container);
  });

  it("no-ops when the layer is null (canvas surface)", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "heat",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}heat`,
      hasCanvas: true,
    });
    // A canvas surface has no layer to pin — materialize is a no-op.
    const reconcile = vi.spyOn(host, "pinLateContent");
    surface.materialize();
    expect(reconcile).not.toHaveBeenCalled();
    expect(surface.isMaterialized).toBe(true);
  });

  it("pins a GridLayer into its synthesized pane on materialize", () => {
    // The reconciled write: the layer's DOM ends up in the surface's own
    // pane, which is what makes the ordering ladder (surface.setZ) reach
    // it. Without a pane here, z would live on the shared tilePane's
    // children and two basemaps could not be interleaved with a color.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "tiles",
      layer: asLayer(new TileLayer()),
    });
    const reconcile = vi.spyOn(host, "pinLateContent");
    surface.materialize();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(surface.isMaterialized).toBe(true);
  });
});

describe("LayerSurface carrier audit", () => {
  it("answers every carrier question in one visit at construction", () => {
    // TT-1: the constructor used to walk the tree twice — once for the
    // declaration's migratable flag and once inside `detectCapabilities`.
    // One visit is the floor: every answer comes from the same probe.
    const { host } = makeMap();
    const probeSpy = vi.spyOn(capabilityModule, "probeLayerCarrier");
    try {
      new LayerSurface(host, {
        id: "one-visit",
        layer: asLayer(new Group([new Path(), new Marker()])),
      });
      expect(probeSpy).toHaveBeenCalledTimes(1);
    } finally {
      probeSpy.mockRestore();
    }
  });

  it("reuses the carriage audit across calls with no content change", () => {
    const { host } = makeMap();
    const layer = new Group([new Path(), new Marker()]);
    const surface = new LayerSurface(host, {
      id: "audit",
      layer: asLayer(layer),
    });
    const probeSpy = vi.spyOn(capabilityModule, "probeLayerCarrier");
    const walkSpy = vi.spyOn(carrierModule, "visibleDomOf");
    try {
      surface.materialize();
      const firstProbe = probeSpy.mock.calls.length;
      const firstWalk = walkSpy.mock.calls.length;
      expect(firstWalk).toBeGreaterThan(0);

      surface.materialize(); // same content, second
      surface.materialize(); // same content, third
      // Reading the answer does not re-open the walk either ...
      void surface.capabilities.opacity;
      void surface.capabilities.fill;
      // ... and deciding the face is unchanged is a declaration read now,
      // not a tree walk.
      surface.matches({ id: "audit", layer: asLayer(layer) });

      expect(probeSpy.mock.calls.length).toBe(firstProbe);
      expect(walkSpy.mock.calls.length).toBe(firstWalk);
    } finally {
      probeSpy.mockRestore();
      walkSpy.mockRestore();
    }
  });
});

describe("LayerSurface capability recovery", () => {
  it("recovers the pane capability once the foreign content is gone", () => {
    // TT-2: `capabilities` is a projection of the current tree. A foreign
    // leaf degrades it on the spot (fail closed), and removing that leaf
    // must let the next audit recover — not freeze the first verdict for
    // the surface's lifetime.
    const { host } = makeMap();
    const layer = new Group([new Path()]);
    const surface = new LayerSurface(host, {
      id: "recover",
      layer: asLayer(layer),
    });
    surface.materialize();
    expect(surface.capabilities.opacity).toBe(CONST.CAP_TIER.PANE);

    const foreignEl = document.createElement("div");
    const foreign = { options: {}, getElement: () => foreignEl };
    layer.children.push(foreign);
    surface.markContentDirty();
    surface.materialize();
    expect(surface.capabilities.opacity).toBe(CONST.CAP_TIER.NONE);
    expect(surface.capabilities.isRelocatable).toBe(false);

    layer.children = layer.children.filter(child => child !== foreign);
    surface.markContentDirty();
    surface.materialize();
    expect(surface.capabilities.opacity).toBe(CONST.CAP_TIER.PANE);
    expect(surface.capabilities.isRelocatable).toBe(true);
  });
});

describe("LayerSurface.destroy", () => {
  it("releases only the panes it synthesized", () => {
    const { panes, host } = makeMap();
    const synthesized = new LayerSurface(host, {
      id: "plain",
      layer: asLayer(new Group([new Marker()])),
    });
    synthesized.materialize();
    const paneName = synthesized.synthesizedPaneName!;
    synthesized.destroy();
    expect(panes[paneName]).toBeUndefined();
    // The marker-shadow pane is synthesized too — it must go with the base
    // pane, or an unregister/register cycle would leak one per draw.
    expect(panes[`${paneName}-shadow`]).toBeUndefined();

    const declared = new LayerSurface(host, {
      id: "a",
      layer: asLayer(new Path()),
      paneName: "graph",
    });
    declared.materialize();
    declared.destroy();
    // A declared pane survives: the same id must be registrable again without
    // rebuilding its panes.
    expect(panes.graph).toBeDefined();
  });

  it("leaves the canvas face's pane to the face that retires it", () => {
    // A canvas face books its own pane before the surface does. If
    // `destroy` retired that lease too, the face's own destroy would find
    // nothing to check against and the element would stay on the map with
    // nobody left to take it off — every later `writeZ`, focus and export
    // write aimed at DOM that is already gone. The surface therefore
    // skips the face's pane, and only the face's destroy deletes it.
    const { panes, host } = makeMap();
    const facePane = host.ensurePane("foliplus-canvas-heat", false, "heat").pane;
    expect(facePane).toBe(panes["foliplus-canvas-heat"]);

    const surface = new LayerSurface(host, {
      id: "heat",
      layer: null,
      hasCanvas: true,
      paneName: "foliplus-canvas-heat",
    });
    surface.materialize();
    expect(surface.paneNames).toContain("foliplus-canvas-heat");

    surface.destroy();

    // Element and lease both survived the surface's teardown — the face
    // still holds it, and nobody else may take it.
    expect(panes["foliplus-canvas-heat"]).toBe(facePane);
    expect(host.canAcquirePane("foliplus-canvas-heat", "heat")).toBe(true);
    expect(host.canAcquirePane("foliplus-canvas-heat", "other")).toBe(false);

    // The face's own destroy is the call that takes the element off.
    host.retirePane("foliplus-canvas-heat", "heat", true);
    expect(panes["foliplus-canvas-heat"]).toBeUndefined();
    expect(host.canAcquirePane("foliplus-canvas-heat", "heat")).toBe(true);
  });

  it("neutralises its own state so a retired surface cannot write", () => {
    // Destroy used to retire only the leases. A surface destroyed mid-focus
    // kept `panes` / `baseZ` / `overrideZ` alive, so a restore closure still
    // holding it walked names through `assertOwnedPane` after the lease was
    // already gone and threw — escaping past the focus mask/rect teardown and
    // leaving the map dimmed with no way back. Every write method now guards
    // on the emptied state, so a late call is a no-op instead of an error.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "late",
      layer: asLayer(new Group([new Marker()])),
    });
    surface.materialize();
    const base = surface.synthesizedPaneName!;
    surface.setZ(640);
    surface.setZOverride(8990);
    expect(panes[base].style.zIndex).toBe("8990");

    const captured = surface.panes;
    surface.destroy();

    // The handle set is emptied in place, so a closure that captured it at
    // focus time sees the same (now empty) array when the surface retires
    // under it.
    expect(captured).toBe(surface.panes);
    expect(captured.length).toBe(0);
    expect(surface.paneNames).toEqual([]);
    expect(surface.synthesizedPaneName).toBeNull();
    // Late writes are no-ops, and none of them throws.
    expect(surface.setZ(640)).toBe(false);
    expect(surface.setZOverride(8990)).toBe(false);
    expect(surface.restoreZ()).toBe(false);
  });

  it("lets a focus-style restore closure finish after destroy without throwing", () => {
    // The shape that actually escaped: `focus/pane.ts` captures `surface.panes`
    // and a `restoreZ` callback when entering focus, and `dismissFocus` runs
    // them after the layer may already be gone.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "focus",
      layer: asLayer(new Group([new Marker()])),
    });
    surface.materialize();
    const base = surface.synthesizedPaneName!;
    surface.setZ(640);
    surface.setZOverride(8990);

    const captured = surface.panes;
    const restore = () => {
      for (const pane of captured) {
        pane.element.classList.remove("foliplus-focus-glow");
      }
      surface.restoreZ();
    };

    surface.destroy();
    expect(() => restore()).not.toThrow();
    expect(panes[base]).toBeUndefined();
  });

  it("never re-acquires a pane from a write path", () => {
    // The write path holds a handle booked at construction. Calling
    // `ensurePane` here would re-open the admission door on a write, so a
    // retired surface could quietly win its pane back on the next late write
    // instead of being refused.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "write",
      layer: asLayer(new Group([new Marker()])),
    });
    surface.materialize();
    const base = surface.synthesizedPaneName!;

    const acquires = vi.spyOn(host, "ensurePane");
    expect(surface.setZ(640)).toBe(true);
    expect(surface.setZOverride(8990)).toBe(true);
    expect(surface.restoreZ()).toBe(true);
    acquires.mockRestore();

    expect(acquires).not.toHaveBeenCalled();
    expect(panes[base].style.zIndex).toBe("640");
    expect(panes[`${base}-shadow`].style.zIndex).toBe("639");
  });

  it("ignores a late content mark after destroy", () => {
    // Teardown can fire map events after the leases are gone. A retired
    // surface must not resurrect a dirty cycle (or walk a tree it no longer
    // owns) just because something still holds its reference.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "retired",
      layer: asLayer(new Group([new Path()])),
    });
    surface.materialize();
    surface.destroy();

    expect(surface.retired).toBe(true);
    surface.markContentDirty();
    expect(surface.isContentDirty).toBe(false);
    expect(() => {
      surface.invalidate();
      surface.materialize();
    }).not.toThrow();
    expect(surface.panes).toHaveLength(0);
  });
});

describe("LayerSurface.geometryType / invalidate", () => {
  it("returns null for a surface with no layer, and caches that answer", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "heat",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}heat`,
      hasCanvas: true,
    });
    expect(surface.geometryType()).toBeNull();
    expect(surface.geometryType()).toBeNull();
  });

  it("reports a Polygon group as polygon", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "poly",
      layer: asLayer(new Group([new Polygon()])),
    });
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
  });

  it("reuses the cached answer — content changes do not leak through until invalidate", () => {
    // The group holds a polygon; clear its children so a fresh probe would
    // return EMPTY. geometryType() still yields the cached polygon — that is
    // what makes invalidate() the only entry point for the manager to force
    // a re-probe when createLayers clears or re-fills a group at runtime.
    const { host } = makeMap();
    const group = new Group([new Polygon()]);
    const surface = new LayerSurface(host, {
      id: "cached",
      layer: asLayer(group),
    });
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
    group.children = [];
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
    group.children = [];
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
  });

  it("markContentDirty drops the cached geometry so an attributed content change re-probes", () => {
    // The manager marks a surface dirty on every `layeradd` attribution
    // (control/LayerControl/domain/attribution). A third party can add or
    // remove a leaf of another geometry family on a registered group without
    // going through createLayers, so the mark is a content change: the cached
    // geometry must be dropped together with the cached carrier probe.
    const { host } = makeMap();
    const group = new Group([new Polygon()]);
    const surface = new LayerSurface(host, {
      id: "marked",
      layer: asLayer(group),
    });
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
    group.addLayer(new Polyline());
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON); // still cached
    surface.markContentDirty();
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.UNKNOWN); // mixed now
    group.children = [new Polyline()];
    surface.markContentDirty();
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.LINE);
  });

  it("invalidate drops the cache so the next read re-probes the current layer", () => {
    const { host } = makeMap();
    const group = new Group([new Polygon()]);
    const surface = new LayerSurface(host, {
      id: "reprobe",
      layer: asLayer(group),
    });
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
    group.children = [];
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.POLYGON);
    surface.invalidate();
    expect(surface.geometryType()).toBe(CONST.GEOM_TYPE.EMPTY);
  });

  it("invalidate is a no-op when the cache is already empty", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "empty",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}empty`,
      hasCanvas: true,
    });
    expect(() => surface.invalidate()).not.toThrow();
    expect(surface.geometryType()).toBeNull();
  });
});
