// test/js/core/layer/runtime/layerSurface - pane resolution for one layer surface.
import {
  Group,
  Marker,
  Path,
  TileLayer,
  makeMap,
  resetSurfaceMocks,
  specs,
} from "./layerSurface.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerSurface, type PaneSpec } from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";
import * as carrierModule from "#core/layer/runtime/carrier.js";

beforeEach(resetSurfaceMocks);

describe("LayerSurface pane resolution", () => {
  it("takes the declared pane as base and never synthesizes one", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
    });
    expect(surface.paneNames).toEqual(["graph"]);
    expect(surface.synthesizedPaneName).toBeNull();
    expect(surface.panes[0].role).toBe("base");
    // The base pane carries a renderer: the surface places Path content itself.
    expect(surface.panes[0].renderer).not.toBeNull();
  });

  it("appends sub-panes in declaration order, without a renderer each", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: specs("graph", "node", "label"),
    });
    // paneName is also paneSpecs[0]; it must not be listed twice.
    expect(surface.paneNames).toEqual(["graph", "node", "label"]);
    expect(surface.panes.map(p => p.role)).toEqual(["base", "sub", "sub"]);
    // A sub-pane's renderer belongs to the content that routes into it
    // (createLayers' ensureVector): building one here would put an empty
    // full-size <svg> in every label pane.
    expect(surface.panes[1].renderer).toBeNull();
    expect(window.L.svg).toHaveBeenCalledTimes(1);
  });

  it("skips a declared spec the tree already routes into", () => {
    // `addMissingSpecs` fills the gap the non-declared branches leave (they
    // only walk discovered or synthesized panes) — but a spec whose name is
    // ALREADY booked by discovery must not be double-added: the handle the
    // tree routed into is the one that stands.
    const { host } = makeMap();
    const annName = "foliplus-label-a";
    const surface = new LayerSurface(host, {
      id: "a",
      layer: { options: { pane: annName } } as unknown as L.Layer,
      paneSpecs: [{ role: "label", order: 1, name: annName }],
    });

    expect(surface.paneNames.filter(name => name === annName)).toHaveLength(1);
  });

  it("resolves the declared base's role by name, not by position", () => {
    // A spec list whose index 0 is NOT the declared pane (an appended label
    // pane arriving first): the base must take its own spec's role — or
    // none — while the extra spec still gets its pane booked. A position-
    // based read would stamp `label` onto the base and drop the label
    // pane entirely.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: [
        { role: "label", order: 3, name: "foliplus-label-a" },
        { role: "sub", order: 1, name: "graph" },
      ],
    });

    expect(surface.paneNames).toEqual(["graph", "foliplus-label-a"]);
    expect(surface.panes[0].role).toBe("sub");
    expect(surface.panes[1].role).toBe("label");
    // Defensive assertion, not a bug-fix regression: the pane set the
    // constructor builds always books the declared base first, so no
    // reachable declaration yields "panes non-empty without a content pane".
    // The assertion pins the invariant the carrier is *stated* in (a content
    // pane, never a role), so a future booking order that drops the content
    // pane fails here instead of advertising an opacity write it cannot make.
    expect(surface.capabilities.opacity).toBe("pane");
  });

  it("gives a canvas pane no renderer", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "heat",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}heat`,
      canvas: true,
    });
    expect(surface.paneNames).toEqual([`${CONST.CANVAS_PANE_PREFIX}heat`]);
    expect(surface.panes[0].renderer).toBeNull();
  });

  it("gives a GridLayer its own synthesized pane — z is per-layer, not shared", () => {
    // First-class basemaps: row order must equal z order across
    // kinds, so a color layer must be able to interleave with two tile
    // layers. A TileLayer that stayed in the shared tilePane could only
    // order itself inside that one stack — retired.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "tiles",
      layer: new TileLayer() as unknown as L.Layer,
    });
    expect(surface.panes.length).toBe(1);
    expect(surface.synthesizedPaneName).toMatch(/^foliplus-pane-/);
    expect(surface.setZ(600)).toBe(true);
  });

  it("adopts the child panes the layer's own tree names", () => {
    const { panes, host } = makeMap();
    host.registerPaneSpecs(specs("own"));
    const child = new Path();
    child.options.pane = "own";
    const foreign = new Path();
    foreign.options.pane = "foreign";
    const surface = new LayerSurface(host, {
      id: "mixed",
      layer: new Group([child, foreign]) as unknown as L.Layer,
    });
    expect(surface.paneNames).toEqual(["own", "foreign"]);
    expect(surface.synthesizedPaneName).toBeNull();
    // A pane we registered for createLayers already has its renderer; a foreign
    // one is claimed by building one.
    expect(window.L.svg).toHaveBeenCalledTimes(1);
    expect(panes.own).toBeDefined();
    expect(panes.foreign).toBeDefined();
  });

  it("synthesizes a stamp-named pane when the layer declares none", () => {
    const { host } = makeMap();
    const layer = new Group([new Marker()]);
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: layer as unknown as L.Layer,
    });
    expect(surface.synthesizedPaneName).toBe(
      `${CONST.FALLBACK_PANE_PREFIX}${window.L.stamp(layer)}`,
    );
    expect(surface.paneNames).toEqual([surface.synthesizedPaneName]);
    expect(surface.panes[0].renderer).not.toBeNull();
    // The first reconcile grows the shadow pane for the marker-bearing tree —
    // before anything is pinned into it. A marker-bearing layer gets its own
    // shadow pane (role "shadow"), so pane writes reach the marker's full
    // visible DOM — the base pane alone never carried the shadow.
    surface.materialize();
    expect(surface.paneNames).toEqual([
      surface.synthesizedPaneName,
      `${surface.synthesizedPaneName}-shadow`,
    ]);
    expect(surface.panes.map(pane => pane.role)).toEqual(["base", "shadow"]);
    // The shadow pane carries no renderer: nothing routes SVG content there.
    expect(surface.panes[1].renderer).toBeNull();
  });

  it("degrades to the none carrier when the carrier audit finds an escape", () => {
    // Fail closed: a surface that promised pane coverage and then fails the
    // completeness audit must stop promising it (the UI hides the write that
    // would have lied) instead of logging and carrying on.
    const { host } = makeMap();
    const layer = new Group([new Marker()]);
    const surface = new LayerSurface(host, {
      id: "escape",
      layer: layer as unknown as L.Layer,
    });
    surface.materialize();
    expect(surface.capabilities.opacity).toBe("pane");

    const escapeError = new Error("[carrier] IMG paint outside the layer's own panes");
    const assertSpy = vi
      .spyOn(carrierModule, "assertInsideOwnedPanes")
      .mockImplementation(() => {
        throw escapeError;
      });
    surface.markContentDirty();
    surface.materialize();
    assertSpy.mockRestore();

    expect(surface.capabilities.opacity).toBe("none");
    expect(surface.capabilities.relocatable).toBe(false);
  });

  it("logs a carrier escape thrown as a non-Error by its string form", () => {
    // `validateCarrier` catches whatever the audit threw — a third-party
    // audit, or a `throw "..."` in a leaf predicate — so it cannot assume an
    // Error instance. A non-Error has no `message`, and reading it blindly
    // would log `undefined` and lose the one detail that names the escape.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "escape-str",
      layer: new Group([new Marker()]) as unknown as L.Layer,
    });
    surface.materialize();

    const escape: unknown = "IMG paint outside the layer's own panes";
    const assertSpy = vi
      .spyOn(carrierModule, "assertInsideOwnedPanes")
      .mockImplementation(() => {
        throw escape;
      });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      surface.markContentDirty();
      surface.materialize();
    } finally {
      assertSpy.mockRestore();
    }

    try {
      expect(surface.capabilities.opacity).toBe("none");
      expect(
        errorSpy.mock.calls.some(call =>
          call
            .slice(1)
            .map(String)
            .some(detail => detail.includes("IMG paint outside")),
        ),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("keeps an already-prefixed carrier error out of the log prefix", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "escape-prefixed",
      layer: new Group([new Marker()]) as unknown as L.Layer,
    });
    surface.materialize();

    const assertSpy = vi
      .spyOn(carrierModule, "assertInsideOwnedPanes")
      .mockImplementation(() => {
        throw new Error("[carrier] IMG paint outside the layer's own panes");
      });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      surface.markContentDirty();
      surface.materialize();
    } finally {
      assertSpy.mockRestore();
    }

    try {
      const call = errorSpy.mock.calls.find(([first]) =>
        String(first).includes("carrier audit failed"),
      );
      expect(call).toBeDefined();
      // One attribution in the prefix; the inner prefix stays in the detail.
      expect(String(call![0])).toBe("[LayerSurface] carrier audit failed:");
      expect(String(call![1])).toContain("[carrier] IMG paint outside");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("synthesizes no shadow pane for a layer without markers", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: new Group([new Path()]) as unknown as L.Layer,
    });
    surface.materialize();
    expect(surface.paneNames).toEqual([surface.synthesizedPaneName]);
  });

  it("materializes a declared spec the tree did not discover (label pane)", () => {
    // The registration edge appends a `role: "label"` spec for layers
    // whose features carry labelable properties; the synthesized branch
    // discovers no such pane from the tree, so `addMissingSpecs` must build
    // it — otherwise the capability is declared and the pane never exists.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "labelable",
      layer: new Group([new Path()]) as unknown as L.Layer,
      paneSpecs: [{ role: "label", order: 1, name: "foliplus-label-x" }],
    });
    surface.materialize();

    expect(surface.paneNames).toEqual([
      surface.synthesizedPaneName,
      "foliplus-label-x",
    ]);
    expect(surface.panes.map(pane => pane.role)).toEqual(["base", "label"]);
    expect(panes["foliplus-label-x"]).toBeDefined();
  });

  it("skips a raw paneSpec naming a Leaflet shared pane", () => {
    // A raw registerLayer({ paneSpecs }) can name `overlayPane` as a
    // sub-pane; the admission gate refuses it BEFORE any DOM change — the
    // shared pane never gets the foliplus class or a lease.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "raw",
      layer: new Path() as unknown as L.Layer,
      paneName: "owned-base",
      paneSpecs: specs("owned-base", "overlayPane"),
    });
    expect(surface.paneNames).toEqual(["owned-base"]);
    expect(panes.overlayPane).toBeUndefined();
  });

  it.each(["overlayPane", "markerPane"])(
    "never adopts the shared %s pane through addMissingSpecs",
    shared => {
      // A raw paneSpec can name a Leaflet shared pane while the layer declares
      // no paneName: the synthesized base is booked first, then
      // `addMissingSpecs` walks the same spec list. An empty shared pane used
      // to be adopted there (style class + lease), so the next `setZ` threw on
      // the write gate and focus mode hid every marker on the map.
      const { panes, host } = makeMap();
      const sharedPane = document.createElement("div");
      panes[shared] = sharedPane;
      const surface = new LayerSurface(host, {
        id: "raw-adopter",
        layer: new Group([new Path()]) as unknown as L.Layer,
        paneSpecs: [{ role: "label", order: 1, name: shared }],
      });
      surface.materialize();

      expect(surface.paneNames).not.toContain(shared);
      // No style stamp and no lease: the shared pane is not this layer's carrier.
      expect(sharedPane.classList.contains("foliplus-layer-pane")).toBe(false);
      // A real write on the surface's own panes: it would throw on the shared
      // pane's write gate if the adoption above had happened.
      expect(surface.setZ(400)).toBe(true);
      surface.destroy();
      expect(sharedPane.classList.contains("foliplus-layer-pane")).toBe(false);
    },
  );

  it("reports a spec addMissingSpecs could not book", () => {
    // A spec the constructor route never discovered, naming a pane another
    // surface holds: it must be refused and reported, not declared in
    // capabilities with no pane behind it.
    const { panes, host } = makeMap();
    new LayerSurface(host, {
      id: "owner",
      layer: new Path() as unknown as L.Layer,
      paneName: "held-sub",
    });
    const surface = new LayerSurface(host, {
      id: "target",
      layer: new Path() as unknown as L.Layer,
      paneSpecs: [{ role: "label", order: 1, name: "held-sub" }],
    });
    surface.materialize();

    expect(surface.paneNames).toEqual([surface.synthesizedPaneName]);
    expect(surface.panes.map(pane => pane.role)).toEqual(["base"]);
    expect(panes["held-sub"]).toBeDefined();
  });

  it("falls back to a synthesized pane when every discovered pane is refused", () => {
    // A tree whose only child pane is held by another surface would
    // otherwise report pane coverage while holding no base carrier at all.
    const { host } = makeMap();
    new LayerSurface(host, {
      id: "owner",
      layer: { options: { pane: "foliplus-shared" } } as unknown as L.Layer,
      paneName: "foliplus-shared",
    });
    const sharer = { options: { pane: "foliplus-shared" } } as unknown as L.Layer;
    const second = new LayerSurface(host, { id: "sharer", layer: sharer });
    second.materialize();
    // The degraded surface ends up with its own provably exclusive pane.
    expect(second.paneNames).toEqual([second.synthesizedPaneName]);
    expect(second.synthesizedPaneName).toMatch(/^foliplus-pane-/);
  });

  it("skips a discovered child pane that another surface claims", () => {
    // Two trees naming the same child pane: the second surface must leave
    // the name to its first owner instead of co-writing it — the warn names
    // the skip, and the claimed pane stays out of the second pane set.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { host } = makeMap();
    const first = new LayerSurface(host, {
      id: "owner",
      layer: { options: { pane: "foliplus-shared" } } as unknown as L.Layer,
      paneName: "foliplus-shared",
    });
    expect(first.paneNames).toContain("foliplus-shared");

    const sharer = {
      options: { pane: "foliplus-shared" },
    } as unknown as L.Layer;
    const second = new LayerSurface(host, { id: "sharer", layer: sharer });
    expect(second.paneNames).not.toContain("foliplus-shared");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("skipped discovered pane"),
    );
    warnSpy.mockRestore();
  });

  it("warns and skips the shadow pane when a declared spec claims its name", () => {
    // A declared pane named `<base>-shadow` (the collision only a caller can
    // manufacture, but a real one): the surface must not double-book the name
    // — the declared pane stands, the marker-shadow synthesis degrades to a
    // warn, and shadows stay on Leaflet's shared shadowPane.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { panes, host } = makeMap();
    const layer = new Group([new Marker()]);
    // Stamp first so the test can predict the synthesized base pane's name.
    const baseName = `foliplus-pane-${window.L.stamp(layer)}`;
    const surface = new LayerSurface(host, {
      id: "claimed",
      layer: layer as unknown as L.Layer,
      paneSpecs: [{ role: "sub", order: 1, name: `${baseName}-shadow` }],
    });
    surface.materialize();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("already claimed by a declared"),
    );
    // The claimed name keeps the declared spec's identity — it is not a
    // shadow pane, so nothing treats it as one.
    expect(
      (surface as unknown as { shadowPaneName: string | null }).shadowPaneName,
    ).toBeNull();
    expect(surface.panes.find(pane => pane.name === `${baseName}-shadow`)?.role).toBe(
      "sub",
    );
    expect(panes[`${baseName}-shadow`]).toBeDefined();
    warnSpy.mockRestore();
  });

  it("never writes pointer-events onto a pane", () => {
    // Whether a pane's content takes a hit is that content's own call:
    // LabelCanvas writes `none` on itself, a data canvas is re-enabled by
    // the canvas rule in LayerControl/focus.css. The surface stays out of it.
    const { panes, host } = makeMap();
    new LayerSurface(host, {
      id: "mixed",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: specs("graph", "label"),
    });
    expect(panes.graph.style.pointerEvents).toBe("");
    expect(panes.label.style.pointerEvents).toBe("");
  });

  it("skips a duplicate base pane name in the specs slice", () => {
    // specs("graph","label") with paneName="graph" → the slice(1) loop sees
    // only "label". If someone passes specs("graph","graph"), the second "graph"
    // must not create a second pane with the same name.
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "dup",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: [
        { role: "base", order: 0, name: "graph" },
        { role: "sub", order: 1, name: "graph" },
      ],
    });
    expect(surface.paneNames).toEqual(["graph"]);
    expect(Object.keys(panes).filter(k => k === "graph")).toHaveLength(1);
  });

  it("leaves the shadow pane unset when another surface holds its lease", () => {
    // A shadow name is not ownership. surface-a owns `baseA-shadow` as its own
    // base pane, so surface-b must not synthesize a shadow there: recording
    // the refused name would land in the marker's `options.shadowPane` and the
    // next `setIcon` would migrate its shadow into a foreign pane (cross-owner
    // DOM move). The booking must stay out of `shadowPaneName`.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { panes, host } = makeMap();
    new LayerSurface(host, {
      id: "a",
      layer: new Path() as unknown as L.Layer,
      paneName: "baseA-shadow",
    }).materialize();

    const marker = new Marker();
    const layer = new Group([marker]);
    const surface = new LayerSurface(host, {
      id: "b",
      layer: layer as unknown as L.Layer,
      paneName: "baseA",
    });
    surface.materialize();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("could not be acquired"),
    );
    expect(
      (surface as unknown as { shadowPaneName: string | null }).shadowPaneName,
    ).toBeNull();
    expect(surface.paneNames).toEqual(["baseA"]);
    // The owner keeps its pane and its lease ...
    expect(panes["baseA-shadow"]).toBeDefined();
    expect(host.canAcquirePane("baseA-shadow", "a")).toBe(true);
    expect(host.canAcquirePane("baseA-shadow", "b")).toBe(false);
    // ... and no marker option points at it.
    expect(marker.options.shadowPane).toBeUndefined();
    warnSpy.mockRestore();
  });

  it("stops promising pane coverage when the fallback pane is refused", () => {
    // The fallback name is stamped from L.stamp, so a refusal means a pane of
    // that exact name already exists and is not provably ours. With no base
    // carrier at all the surface must stop advertising a z / opacity write
    // that would land nowhere: recording the refused name as its carrier used
    // to claim coverage over a pane the surface never held.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { host } = makeMap();
    window.L.stamp = vi.fn(() => 1);
    host.ensurePane("foliplus-pane-1", false, "other");

    const surface = new LayerSurface(host, {
      id: "nobody",
      layer: new Group([new Marker()]) as unknown as L.Layer,
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("could not create fallback pane"),
    );
    expect(surface.panes).toHaveLength(0);
    expect(surface.synthesizedPaneName).toBeNull();
    expect(surface.capabilities.opacity).toBe("none");
    expect(surface.capabilities.relocatable).toBe(false);
    // The other surface keeps its lease, and the write path answers "no pane
    // here" instead of writing to a name nobody holds.
    expect(host.canAcquirePane("foliplus-pane-1", "other")).toBe(true);
    expect(host.canAcquirePane("foliplus-pane-1", "nobody")).toBe(false);
    expect(surface.setZ(640)).toBe(false);
    expect(surface.setZOverride(8990)).toBe(false);
    warnSpy.mockRestore();
  });
});

describe("LayerSurface.setZ", () => {
  it("writes each pane's z as base + its own order, pane by pane", () => {
    // Three panes (graph, node, label — the shape MeasureControl paints) so the
    // offset is checked for the third pane too, not just the first sub-pane.
    const { panes, host } = makeMap();
    const declared = specs("graph", "node", "label");
    host.registerPaneSpecs(declared);
    const graph = new Path();
    graph.options.pane = "graph";
    const node = new Path();
    node.options.pane = "node";
    const label = new Path();
    label.options.pane = "label";
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Group([graph, node, label]) as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: declared,
    });
    expect(surface.setZ(620)).toBe(true);
    expect(panes.graph.style.zIndex).toBe("620");
    expect(panes.node.style.zIndex).toBe("621");
    expect(panes.label.style.zIndex).toBe("622");
  });

  it("writes the synthesized pane's z", () => {
    const { panes, host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: new Group([new Marker()]) as unknown as L.Layer,
    });
    surface.materialize();
    expect(surface.setZ(640)).toBe(true);
    expect(panes[surface.synthesizedPaneName!].style.zIndex).toBe("640");
    // The shadow pane rides one step below its layer: shadows must paint
    // under their icons by pane ladder, not DOM order (marker icons carry an
    // inline z-index that goes negative near the viewport top).
    expect(panes[`${surface.synthesizedPaneName!}-shadow`].style.zIndex).toBe("639");
  });
});

describe("LayerSurface.setZOverride / restoreZ", () => {
  const makeStacked = () => {
    const { panes, host } = makeMap();
    const declared = specs("graph", "node", "label");
    host.registerPaneSpecs(declared);
    const graph = new Path();
    graph.options.pane = "graph";
    const node = new Path();
    node.options.pane = "node";
    const label = new Path();
    label.options.pane = "label";
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Group([graph, node, label]) as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: declared,
    });
    return { panes, surface };
  };

  it("lifts every pane to base + its own order, so the layer's internal order survives", () => {
    const { panes, surface } = makeStacked();
    surface.setZ(620);
    expect(surface.setZOverride(8990)).toBe(true);
    expect(panes.graph.style.zIndex).toBe("8990");
    expect(panes.node.style.zIndex).toBe("8991");
    expect(panes.label.style.zIndex).toBe("8992");
  });

  it("restores the ordering pass's z, pane by pane", () => {
    const { panes, surface } = makeStacked();
    surface.setZ(620);
    surface.setZOverride(8990);
    expect(surface.restoreZ()).toBe(true);
    expect(panes.graph.style.zIndex).toBe("620");
    expect(panes.node.style.zIndex).toBe("621");
    expect(panes.label.style.zIndex).toBe("622");
  });

  it("restores the panes' pre-lift z when the ordering pass has not written yet", () => {
    const { panes, surface } = makeStacked();
    // PaneManager gave the declared panes their provisional z, so that is what
    // a lift records and restore returns to.
    expect(panes.graph.style.zIndex).toBe("600");
    expect(panes.node.style.zIndex).toBe("601");
    expect(panes.label.style.zIndex).toBe("602");
    expect(surface.setZOverride(8990)).toBe(true);
    expect(surface.restoreZ()).toBe(true);
    expect(panes.graph.style.zIndex).toBe("600");
    expect(panes.node.style.zIndex).toBe("601");
    expect(panes.label.style.zIndex).toBe("602");
  });

  it("keeps the lift while the ordering pass re-runs, then lands on the newer slot", () => {
    const { panes, surface } = makeStacked();
    surface.setZ(620);
    surface.setZOverride(8990);
    surface.setZ(650);
    expect(panes.graph.style.zIndex).toBe("8990");
    expect(surface.restoreZ()).toBe(true);
    expect(panes.graph.style.zIndex).toBe("650");
    expect(panes.node.style.zIndex).toBe("651");
    expect(panes.label.style.zIndex).toBe("652");
  });

  it("ignores a second lift and a restore with nothing lifted", () => {
    const { surface } = makeStacked();
    expect(surface.restoreZ()).toBe(false);
    expect(surface.setZOverride(8990)).toBe(true);
    expect(surface.setZOverride(7000)).toBe(false);
  });

  it("returns false for a surface that paints through no pane of its own", () => {
    // Only reachable when the layer is absent — LayerSurface bails out with an
    // empty panes array. Every kind that has a real layer now gets at least
    // one synthesized pane, including GridLayer (first-class basemaps).
    const { host } = makeMap();
    const surface = new LayerSurface(host, { id: "ghost", layer: null });
    expect(surface.panes).toEqual([]);
    expect(surface.setZOverride(8990)).toBe(false);
    expect(surface.restoreZ()).toBe(false);
  });

  it("handles restoreZ with zBefore unset (defensive guard)", () => {
    // setZOverride always sets zBefore before overrideZ, so this state is
    // unreachable through the public API. The ?? [] on the loop guards against
    // a future refactor that forgets to set it — it should no-op, not throw.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "plain",
      layer: new Group([new Marker()]) as unknown as L.Layer,
    });
    Object.defineProperty(surface, "overrideZ", {
      value: 8990,
      writable: true,
      configurable: true,
    });
    expect(surface.restoreZ()).toBe(true);
    expect(
      (Object.getOwnPropertyDescriptor(surface, "overrideZ")?.value),
    ).toBeUndefined();
  });

  it("is a translation, not a re-sort: the panes' relative order holds at both bases", () => {
    // Two sub-panes plus the layer's label pane. `writeZ` prices an
    // label pane at base + LABEL_Z_OFFSET and ignores its order, so it
    // lands level with a sub-pane; a focus lift must not change that
    // relationship, only the base everything sits at.
    const { panes, host } = makeMap();
    const declared: PaneSpec[] = [
      { role: "base", order: 0, name: "graph" },
      { role: "sub", order: 1, name: "node" },
      { role: "sub", order: 2, name: "label" },
      { role: "label", order: 3, name: "ann" },
    ];
    host.registerPaneSpecs(declared);
    const mk = (name: string) => {
      const path = new Path();
      path.options.pane = name;
      return path;
    };
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Group([
        mk("graph"),
        mk("node"),
        mk("label"),
        mk("ann"),
      ]) as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: declared,
    });
    // The pairwise relation matrix (-1 / 0 / 1) pins the ordering without
    // naming a single value.
    const relations = () => {
      const z = ["graph", "node", "label", "ann"].map(n =>
        Number(panes[n].style.zIndex),
      );
      return z.map(a => z.map(b => Math.sign(a - b)));
    };
    surface.setZ(620);
    const ordered = relations();
    surface.setZOverride(8990);
    expect(panes.graph.style.zIndex).toBe("8990");
    expect(relations()).toEqual(ordered);
    surface.restoreZ();
    expect(relations()).toEqual(ordered);
  });
});
