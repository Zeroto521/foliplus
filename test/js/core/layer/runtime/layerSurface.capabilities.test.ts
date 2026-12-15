// test/js/core/layer/runtime/layerSurface.capabilities - the surface's capability match and re-audit.
import {
  CircleMarker,
  GridLayer,
  Group,
  ImageOverlay,
  Marker,
  MarkerClusterGroup,
  Path,
  makeMap,
  resetSurfaceMocks,
  specs,
} from "./layerSurface.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLUSTER_CAPABILITIES,
  LayerSurface,
  deriveLayerKind,
} from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";

beforeEach(resetSurfaceMocks);

describe("LayerSurface.matches", () => {
  it("is true only for the same layer object and the same declaration", () => {
    const { host } = makeMap();
    const layer = new Group();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: layer as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: specs("graph", "label"),
    });
    const base = {
      id: "a",
      layer: layer as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: specs("graph", "label"),
    };
    expect(surface.matches(base)).toBe(true);
    expect(surface.matches({ ...base, layer: new Group() as unknown as L.Layer })).toBe(
      false,
    );
    expect(surface.matches({ ...base, paneName: "other" })).toBe(false);
    expect(surface.matches({ ...base, paneSpecs: specs("graph") })).toBe(false);
    // A declaration that names no panes at all, and one that names the same
    // number but not the same panes.
    expect(surface.matches({ ...base, paneSpecs: undefined })).toBe(false);
    expect(surface.matches({ ...base, paneSpecs: specs("graph", "other") })).toBe(
      false,
    );
    // Same names, but a different role on the second pane.
    expect(
      surface.matches({
        ...base,
        paneSpecs: [{ ...base.paneSpecs[0] }, { ...base.paneSpecs[1], role: "label" }],
      }),
    ).toBe(false);
  });

  it("re-derives the size capability on the next audit without rebuilding", () => {
    // TT-2: a probe result is a projection of the current tree, not part of
    // the face identity. A group that later gained a pixel-radius leaf keeps
    // the same surface; the next audit answers the fresh capability.
    const { host } = makeMap();
    const layer = new Group();
    const base = {
      id: "grow",
      layer: layer as unknown as L.Layer,
      paneName: "graph",
      paneSpecs: specs("graph", "label"),
    };
    const surface = new LayerSurface(host, base);
    surface.materialize();
    expect(surface.capabilities.size).toBe(CONST.CAP_TIER.NONE);
    expect(surface.matches(base)).toBe(true);

    layer.addLayer(new CircleMarker());
    // Capability is not face identity: the same surface is reused ...
    expect(surface.matches(base)).toBe(true);
    // ... and the next dirty audit reports the fresh answer.
    surface.markContentDirty();
    surface.materialize();
    expect(surface.capabilities.size).toBe(CONST.CAP_TIER.NATIVE);

    // And the reverse: a tree that lost its radius leaf stops claiming a
    // capability it no longer has, again without a rebuild.
    layer.children = [];
    expect(surface.matches(base)).toBe(true);
    surface.markContentDirty();
    surface.materialize();
    expect(surface.capabilities.size).toBe(CONST.CAP_TIER.NONE);
  });

  it("treats a changed fill as the same face — a repaint, not a rebuild", () => {
    const { host } = makeMap();
    const base = {
      id: "solid",
      layer: null,
      paneName: `${CONST.COLOR_PANE_PREFIX}solid`,
      canvas: true,
      color: "#000000",
    };
    const surface = new LayerSurface(host, base);
    expect(surface.matches(base)).toBe(true);
    expect(surface.matches({ ...base, color: "#ffffff" })).toBe(true);
  });

  it("treats the color going away as a different face (both directions)", () => {
    // `zoomRange: "none"` is the color the color branch buys. If a re-register
    // that drops the fill matched the old face, a real canvas would inherit a
    // capability it does not have — the pane would keep answering "no range"
    // after the map could hide it again. Presence is the invariant, not value.
    const { host } = makeMap();
    const color = {
      id: "solid",
      layer: null,
      paneName: `${CONST.COLOR_PANE_PREFIX}solid`,
      canvas: true,
      color: "#000000",
    };
    const surface = new LayerSurface(host, color);
    expect(surface.matches({ ...color, color: null })).toBe(false);
    expect(surface.matches({ ...color, color: undefined })).toBe(false);

    const bare = new LayerSurface(host, { ...color, color: undefined });
    expect(bare.matches({ ...color, color: undefined })).toBe(true);
    expect(bare.matches(color)).toBe(false);
  });

  // ── getBounds comparison compares the declared provider by presence ──────
  // `capabilities.bounds` is derived from the OR of `hasBoundsProvider(layer)`
  // and `opts.getBounds != null`. `matches` must detect when that OR changes:
  //   - A layer with a native `getBounds` always has `capabilities.bounds: true`
  //     regardless of the provider field, so the provider is irrelevant —
  //     reference equality would read "changed" on every fresh arrow.
  //   - A layer without a native `getBounds` (canvas, third-party wrapper)
  //     derives its bounds entirely from the provider, so adding or removing
  //     it changes `capabilities.bounds` and must trigger a rebuild.
  // Presence (`!= null`), not reference — callers hand a fresh arrow each
  // register, and a different arrow for the same shape is not a different face.

  it("compares provider presence even when the layer has its own getBounds", () => {
    const { host } = makeMap();
    const layer = new Path();
    Object.assign(layer, { getBounds: vi.fn() });
    const base = {
      id: "a",
      layer: layer as unknown as L.Layer,
      paneName: "graph",
    };
    const surface = new LayerSurface(host, base);
    expect(surface.matches(base)).toBe(true);
    // Provider added: declaration changed, even though `capabilities.bounds`
    // is already true from the native method.
    expect(surface.matches({ ...base, getBounds: () => null })).toBe(false);
    // Reversed: surface built with a provider, matched without one.
    const withProvider = new LayerSurface(host, { ...base, getBounds: () => null });
    expect(withProvider.matches(base)).toBe(false);
    expect(withProvider.matches({ ...base, getBounds: () => null })).toBe(true);
  });

  it("reports changed when a provider is added to a layer with no native getBounds", () => {
    const { host } = makeMap();
    const layer = { options: {} }; // no getBounds method
    const base = {
      id: "a",
      layer: layer as unknown as L.Layer,
    };
    const surface = new LayerSurface(host, base);
    // No provider → provider added: `capabilities.bounds` false → true.
    expect(surface.matches({ ...base, getBounds: () => null })).toBe(false);
  });

  it("reports changed when a provider is removed from a layer with no native getBounds", () => {
    const { host } = makeMap();
    const layer = { options: {} };
    const base = {
      id: "a",
      layer: layer as unknown as L.Layer,
    };
    const withProvider = new LayerSurface(host, { ...base, getBounds: () => null });
    // Provider → no provider: `capabilities.bounds` true → false.
    expect(withProvider.matches(base)).toBe(false);
  });

  it("reports changed when a canvas surface gains or loses its provider", () => {
    const { host } = makeMap();
    const base = {
      id: "heat",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}heat`,
      canvas: true,
    };
    const surface = new LayerSurface(host, base);
    // No provider → provider: capabilities.bounds false → true.
    expect(surface.matches({ ...base, getBounds: () => null })).toBe(false);
    // Reversed: provider → no provider.
    const withProvider = new LayerSurface(host, { ...base, getBounds: () => null });
    expect(withProvider.matches(base)).toBe(false);
    // Same provider shape, different ref — not a different face.
    expect(withProvider.matches({ ...base, getBounds: () => null })).toBe(true);
  });
});

describe("LayerSurface capabilities", () => {
  it("reports opacity none for a MarkerClusterGroup layer", () => {
    const { host } = makeMap();
    const cluster = new MarkerClusterGroup();
    const surface = new LayerSurface(host, {
      id: "cluster",
      layer: cluster as unknown as L.Layer,
    });
    expect(surface.capabilities.opacity).toBe("none");
    expect(surface.capabilities.zoomRange).toBe("none");
    expect(surface.capabilities.relocatable).toBe(false);
  });

  it("instanceof false: L.MarkerClusterGroup is a function but layer is not an instance", () => {
    const { host } = makeMap();
    const saved = (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup;
    const Ctor = function NotCluster() {} as unknown as new (
      ...args: never[]
    ) => unknown;
    (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup = Ctor;
    const layer = new Path() as unknown as L.Layer;
    const surface = new LayerSurface(host, {
      id: "plain",
      layer,
    });
    expect(surface.capabilities.opacity).not.toBe("none");
    (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup = saved;
  });

  it("fallback: _topClusterLevel is falsy when L.MarkerClusterGroup is undefined", () => {
    const { host } = makeMap();
    const saved = (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup;
    (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup = undefined;
    const layer = new Path() as unknown as L.Layer;
    const surface = new LayerSurface(host, {
      id: "plain2",
      layer,
    });
    expect(surface.capabilities.opacity).not.toBe("none");
    (window.L as { MarkerClusterGroup?: unknown }).MarkerClusterGroup = saved;
  });

  it("reports native opacity and native zoomRange for a GridLayer", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "tiles",
      layer: new GridLayer() as unknown as L.Layer,
    });
    expect(surface.capabilities.opacity).toBe("native");
    expect(surface.capabilities.zoomRange).toBe("native");
    expect(surface.capabilities.relocatable).toBe(true);
  });

  it("reports native opacity but none zoomRange for an ImageOverlay", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "overlay",
      layer: new ImageOverlay() as unknown as L.Layer,
    });
    expect(surface.capabilities.opacity).toBe("native");
    expect(surface.capabilities.zoomRange).toBe("none");
    expect(surface.capabilities.relocatable).toBe(true);
  });

  it("derives the color face's capabilities and pane from its declaration", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "solid",
      layer: null,
      paneName: `${CONST.COLOR_PANE_PREFIX}solid`,
      canvas: true,
      color: "#000000",
    });
    expect(surface.capabilities).toEqual({
      opacity: "pane",
      zoomRange: "pane",
      // A color face has no features to label — the registration edge never
      // declares the `role: "label"` spec for it.
      label: "none",
      fill: "native",
      stroke: "none",
      size: "none",
      // A color face is not a marker surface — the icon axis is inert.
      icon: "none",
      iconColor: "none",
      markerColor: "none",
      relocatable: true,
      bounds: false,
      visibility: "pane",
    });
    // The declared color pane is taken as base — no synthesis, and no SVG
    // renderer, since a flat fill has no vectors to render into.
    expect(surface.paneNames).toEqual([`${CONST.COLOR_PANE_PREFIX}solid`]);
    expect(surface.panes[0].role).toBe("base");
    expect(surface.panes[0].renderer).toBeNull();
    expect(surface.synthesizedPaneName).toBeNull();
  });

  it("keeps the canvas zoom range when no fill is declared", () => {
    // The contrast that makes the color branch worth having: same pane shape,
    // same `canvas` flag, only the fill decides. Without it the pane answers
    // "the map can hide me by zoom", which a basemap must not.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "heat",
      layer: null,
      paneName: `${CONST.CANVAS_PANE_PREFIX}heat`,
      canvas: true,
    });
    expect(surface.capabilities.zoomRange).toBe("pane");
    // Same read: the canvas owns the visibility face, so the profile answers
    // "pane" instead of the branch hard-coding it.
    expect(surface.capabilities.visibility).toBe("pane");
  });

  it("reads the label tier from the declared label pane", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "lab",
      layer: null,
      paneSpecs: [{ role: CONST.PANE_ROLE.LABEL, order: 0, name: "lab" }],
    });
    expect(surface.capabilities.label).toBe("pane");
  });

  // ── bounds: static capability declaration ───────────────────────
  // bounds answers "can this surface be asked for a geographic extent to
  // focus on?" — a yes/no that the UI uses to disable the ⋮ menu's focus
  // action rather than let a click land as a silent no-op. Each branch
  // below is a different reason for yes / no.

  it("reports bounds false for a MarkerClusterGroup (no honest carrier)", () => {
    const { host } = makeMap();
    const cluster = new MarkerClusterGroup();
    const surface = new LayerSurface(host, {
      id: "cluster",
      layer: cluster as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true for a GridLayer with getBounds", () => {
    const { host } = makeMap();
    const tiles = new GridLayer();
    Object.assign(tiles, { getBounds: vi.fn() });
    const surface = new LayerSurface(host, {
      id: "tiles",
      layer: tiles as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false for a GridLayer without getBounds", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "tiles",
      layer: new GridLayer() as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true for an ImageOverlay with getBounds", () => {
    const { host } = makeMap();
    const overlay = new ImageOverlay();
    Object.assign(overlay, { getBounds: vi.fn() });
    const surface = new LayerSurface(host, {
      id: "overlay",
      layer: overlay as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false for an ImageOverlay without getBounds", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "overlay",
      layer: new ImageOverlay() as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true for a pane-painted layer with getBounds", () => {
    const { host } = makeMap();
    const path = new Path();
    Object.assign(path, { getBounds: vi.fn() });
    const surface = new LayerSurface(host, {
      id: "a",
      layer: path as unknown as L.Layer,
      paneName: "graph",
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false for a pane-painted layer without getBounds", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "a",
      layer: new Path() as unknown as L.Layer,
      paneName: "graph",
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true for a canvas surface with a getBounds provider", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "canvas",
      layer: null,
      canvas: true,
      getBounds: () => null,
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false for a canvas surface without a getBounds provider", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "canvas",
      layer: null,
      canvas: true,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds false when paneSpecs is an empty array (partial branch)", () => {
    // Covers the `opts.paneSpecs && opts.paneSpecs.length > 0` condition where
    // paneSpecs is truthy (non-null) but empty — the short-circuit does NOT
    // fire, and the code falls through to the `if (layer)` branch.
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "empty-specs",
      layer: new Path() as unknown as L.Layer,
      paneSpecs: [],
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true when paneSpecs is empty but the layer has getBounds", () => {
    const { host } = makeMap();
    const path = new Path();
    Object.assign(path, { getBounds: vi.fn() });
    const surface = new LayerSurface(host, {
      id: "empty-specs-bounds",
      layer: path as unknown as L.Layer,
      paneSpecs: [],
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false when there is no layer and no canvas", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "empty",
      layer: null,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("reports bounds true for a bare layer with getBounds (no declared pane)", () => {
    // A non-grid, non-native layer with no paneName/paneSpecs/canvas: the
    // surface synthesizes a fallback pane, and bounds is decided by the
    // layer's own getBounds method (not opts.getBounds, which is undefined).
    const { host } = makeMap();
    const path = new Path();
    Object.assign(path, { getBounds: vi.fn() });
    const surface = new LayerSurface(host, {
      id: "bare",
      layer: path as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(true);
  });

  it("reports bounds false for a bare layer without getBounds (no declared pane)", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "bare",
      layer: new Path() as unknown as L.Layer,
    });
    expect(surface.capabilities.bounds).toBe(false);
  });

  it("warns when paneName fails injection safety (covers log.warn)", () => {
    // PANE_NAME_PATTERN is /^[a-zA-Z0-9_-]+$/ — a paneName with a space or
    // special character is rejected, and the surface synthesizes a fallback
    // pane instead. The same degradation now also covers a paneName naming
    // one of Leaflet's shared panes: adopting one would route the layer's
    // z / opacity / focus writes onto a pane every layer draws into.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "inject",
      layer: new Path() as unknown as L.Layer,
      paneName: "bad name with spaces",
    });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("rejected paneName"));
    // The surface falls back to a synthesized pane.
    expect(surface.synthesizedPaneName).not.toBeNull();

    // The shared-pane rejection goes through the same warn + fallback path.
    warnSpy.mockClear();
    const shared = new LayerSurface(host, {
      id: "shared",
      layer: new Path() as unknown as L.Layer,
      paneName: "overlayPane",
    });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("rejected paneName"));
    expect(shared.synthesizedPaneName).not.toBeNull();
    expect(shared.paneNames).not.toContain("overlayPane");
    warnSpy.mockRestore();
  });
});

describe("kind declaration (cluster / tile|vector)", () => {
  it("declared kind:cluster matches the duck-typed cluster capability tier", () => {
    const { host } = makeMap();
    const cluster = new MarkerClusterGroup();
    const ducked = new LayerSurface(host, {
      id: "duck",
      layer: cluster as unknown as L.Layer,
    });
    const declared = new LayerSurface(host, {
      id: "declared",
      layer: cluster as unknown as L.Layer,
      kind: "cluster",
    });
    // Equivalence: declaration and derivation land in the same honest tier.
    expect(declared.capabilities.opacity).toBe("none");
    expect(declared.capabilities.zoomRange).toBe("none");
    expect(declared.capabilities.relocatable).toBe(false);
    expect(declared.capabilities.bounds).toBe(false);
    expect(declared.capabilities.visibility).toBe("native");
    expect(declared.capabilities.opacity).toBe(ducked.capabilities.opacity);
    expect(declared.capabilities.zoomRange).toBe(ducked.capabilities.zoomRange);
    expect(declared.capabilities.relocatable).toBe(ducked.capabilities.relocatable);
    expect(declared.capabilities.bounds).toBe(ducked.capabilities.bounds);
    expect(declared.capabilities.visibility).toBe(ducked.capabilities.visibility);
    expect(declared.capabilities.fill).toBe(ducked.capabilities.fill);
    expect(declared.capabilities.stroke).toBe(ducked.capabilities.stroke);
  });

  it("CLUSTER_CAPABILITIES is the named honest tier", () => {
    expect(CLUSTER_CAPABILITIES).toEqual({
      fill: "none",
      stroke: "none",
      size: "none",
      icon: "none",
      iconColor: "none",
      markerColor: "none",
      opacity: "none",
      zoomRange: "none",
      visibility: "native",
      label: "none",
      relocatable: false,
      bounds: false,
    });
  });

  it("deriveLayerKind: GridLayer is tile, Path/Marker is vector", () => {
    expect(
      deriveLayerKind({ id: "t", layer: new GridLayer() as unknown as L.Layer } as any),
    ).toBe("tile");
    expect(
      deriveLayerKind({ id: "v", layer: new Path() as unknown as L.Layer } as any),
    ).toBe("vector");
    expect(
      deriveLayerKind({ id: "m", layer: new Marker() as unknown as L.Layer } as any),
    ).toBe("vector");
    expect(
      deriveLayerKind({ id: "g", layer: new Group([]) as unknown as L.Layer } as any),
    ).toBe("vector");
  });

  it("deriveLayerKind: declared kind wins; solid/canvas/custom from declaration shape", () => {
    expect(
      deriveLayerKind({
        id: "x",
        layer: new Path() as unknown as L.Layer,
        kind: "cluster",
      } as any),
    ).toBe("cluster");
    expect(deriveLayerKind({ id: "s", layer: null, color: "#000" } as any)).toBe(
      "solid",
    );
    expect(deriveLayerKind({ id: "c", layer: null, canvas: true } as any)).toBe(
      "canvas",
    );
    expect(deriveLayerKind({ id: "u", layer: null, custom: {} } as any)).toBe("custom");
    // Pending Leaflet-layer registration is NOT custom (see hasUnresolvedLayers).
    expect(deriveLayerKind({ id: "p", layer: null } as any)).toBe("vector");
    // L.LayerGroup is a vector-family group.
    (window as { L: Record<string, unknown> }).L.LayerGroup = Group;
    expect(
      deriveLayerKind({ id: "g2", layer: new Group([]) as unknown as L.Layer } as any),
    ).toBe("vector");
  });

  it("kind:custom surface reports the honest none tier", () => {
    const { host } = makeMap();
    const surface = new LayerSurface(host, {
      id: "third",
      layer: null,
      kind: "custom",
      custom: { paint() {} },
    });
    expect(surface.capabilities.opacity).toBe("none");
    expect(surface.capabilities.visibility).toBe("none");
    expect(surface.capabilities.bounds).toBe(false);
  });
});

describe("LayerSurface bounds capability", () => {
  const surface = (host: unknown, id: string, layer: L.Layer) => {
    const s = new LayerSurface(host as never, {
      id,
      layer,
      paneName: "graph",
      paneSpecs: specs("graph"),
    });
    s.materialize();
    return s;
  };

  it("reports bounds for a container whose members carry it (BI-1)", () => {
    const { host } = makeMap();
    const group = new Group();
    group.children.push({ getBounds: () => ({}) } as unknown as L.Layer);
    expect(surface(host, "bi1", group as unknown as L.Layer).capabilities.bounds).toBe(
      true,
    );
  });

  it("keeps bounds off for an empty container and a member without it (BI-2, BI-6)", () => {
    const { host } = makeMap();
    expect(
      surface(host, "bi2", new Group() as unknown as L.Layer).capabilities.bounds,
    ).toBe(false);
    const markerOnly = new Group();
    markerOnly.children.push(new Marker() as unknown as L.Layer);
    // Marker carries getLatLng, not getBounds: the honest answer stays false.
    expect(
      surface(host, "bi6", markerOnly as unknown as L.Layer).capabilities.bounds,
    ).toBe(false);
  });

  it("sees a nested container's leaves (BI-3)", () => {
    const { host } = makeMap();
    const outer = new Group();
    const inner = new Group();
    inner.children.push({ getBounds: () => ({}) } as unknown as L.Layer);
    outer.children.push(inner as unknown as L.Layer);
    expect(surface(host, "bi3", outer as unknown as L.Layer).capabilities.bounds).toBe(
      true,
    );
  });

  it("keeps the 10k-member probe inside its budget (BI-7)", () => {
    const { host } = makeMap();
    const group = new Group();
    const leaf = () =>
      ({ getBounds: () => ({}) as L.LatLngBounds }) as unknown as L.Layer;
    for (let i = 0; i < 10_000; i += 1) group.children.push(leaf());
    const started = Date.now();
    const s = surface(host, "bi7", group as unknown as L.Layer);
    expect(s.capabilities.bounds).toBe(true);
    // Measured on this tree, then pinned; see the PR body.
    expect(Date.now() - started).toBeLessThan(250);
  }, 30_000);
});
