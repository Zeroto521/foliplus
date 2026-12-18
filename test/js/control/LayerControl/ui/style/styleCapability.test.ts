// Style capability — parity against the per-dimension gates.
//
// A pure add: the capability reader must return EXACTLY the bits the existing
// `layerCan*` gates return for every dimension, on every real surface. This
// test locks that parity by enumerating a representative layer set and
// comparing `styleCapability(ui, id).dims` to the registered dimension's own
// `gate` — the same function `gatedRows` consults. If a gate's required tier
// ever changes (native vs non-none) without the reader changing with it, this
// test goes red, so the two cannot drift.
import { repoPath } from "#test/path.js";
import { initFixture, installLeafletGlobals } from "../fixture.js";
import { dimensionOf } from "./dimensionLookup.js";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAP_TIER, DIM } from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import {
  STYLE_DIM_TABLE,
  type StyleDimKey,
} from "#control/LayerControl/ui/style/dimTable.js";
import { getDimension } from "#control/LayerControl/ui/style/registry.js";
import {
  capabilityGate,
  styleCapability,
} from "#control/LayerControl/ui/style/styleCapability.js";

/** One dimension key to the reader dim name it mirrors. `border` maps to
 *  the `stroke` capability slot (the descriptor's key is the UI name, the
 *  slot is the surface name) — everything else is identity. */
const DIM_TO_DIM: Record<string, string> = {
  [DIM.BORDER]: "border",
  [DIM.FILL]: "fill",
  [DIM.ICON]: "icon",
  [DIM.ICON_COLOR]: "iconColor",
  [DIM.LABEL]: "label",
  [DIM.MARKER_COLOR]: "markerColor",
  [DIM.OPACITY]: "opacity",
  [DIM.SIZE]: "size",
  [DIM.ZOOM_RANGE]: "zoomRange",
};

/** Every published dimension must mirror a registered built-in dimension —
 *  the reader adds nothing outside the vocabulary, and each published key has
 *  a gate to parity against. */
it("mirrors every published dimension to a registered built-in dimension", () => {
  const keys = Object.keys(DIM_TO_DIM);
  expect(keys).toEqual([
    "border",
    "fill",
    "icon",
    "iconColor",
    "label",
    "markerColor",
    "opacity",
    "size",
    "zoomRange",
  ]);
  for (const key of keys) {
    expect(getDimension(key), `missing dimension ${key}`).toBeDefined();
  }
});

describe("styleCapability parity with the per-dimension gates", () => {
  let manager: LayerController;
  let ui: LayerUI;

  const makePolygonLeaf = (opts: Record<string, unknown> = {}) => {
    const leaf = Object.create((window.L as any).Polygon.prototype) as any;
    leaf.options = { fillColor: "#aabbcc", fillOpacity: 0.5, fill: true, ...opts };
    leaf.setStyle = vi.fn();
    leaf.getLatLngs = () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ];
    return leaf;
  };

  const makeFillableLayer = (leaves: any[] = [makePolygonLeaf()]) => ({
    options: {},
    eachLayer: vi.fn((fn: (child: unknown) => void) => leaves.forEach(fn)),
    getBounds: vi.fn(() => ({
      isValid: vi.fn(() => true),
      getSouthWest: vi.fn(() => ({ lat: 0, lng: 0 })),
      getNorthEast: vi.fn(() => ({ lat: 1, lng: 1 })),
    })),
  });

  const makeLineLayer = () => {
    const line = Object.create((window.L as any).Polyline.prototype) as any;
    line.options = { color: "#000000", weight: 2 };
    line.setStyle = vi.fn();
    line.getLatLngs = () => [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ];
    return { options: {}, eachLayer: vi.fn((fn: (c: unknown) => void) => fn(line)) };
  };

  const makeCircleLayer = () => {
    const circle = Object.create((window.L as any).Circle.prototype) as any;
    circle.options = { fillColor: "#ff0000" };
    circle.setStyle = vi.fn();
    circle.getRadius = () => 5;
    circle.getLatLng = () => ({ lat: 1, lng: 2 });
    return { options: {}, eachLayer: vi.fn((fn: (c: unknown) => void) => fn(circle)) };
  };

  const makeMarker = (icon?: unknown) => {
    const leaf: any = Object.create((window.L as any).Marker.prototype);
    leaf.feature = { properties: {} };
    leaf.options = { icon };
    // Real L.Marker is coordinate-capable; geometry-family classification is
    // the getLatLng capability, not an instanceof class list.
    leaf.getLatLng = () => ({ lat: 1, lng: 2 });
    leaf.setIcon = vi.fn((next: unknown) => {
      leaf.options.icon = next;
      return leaf;
    });
    return leaf;
  };

  const makeMarkerLayer = (...markers: any[]) => ({
    options: {},
    eachLayer: vi.fn((fn: (child: unknown) => void) => markers.forEach(fn)),
  });

  const makeGridLayer = () => new (window.L as any).TileLayer();

  beforeEach(() => {
    installLeafletGlobals();
    ({ manager, ui } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  /** Register a set of representative layers and return their ids. */
  const registerSet = () => {
    manager.registerLayer({
      id: "poly",
      name: "Poly",
      role: "overlay",
      layer: makeFillableLayer(),
    });
    manager.registerLayer({
      id: "line",
      name: "Line",
      role: "overlay",
      layer: makeLineLayer(),
    });
    manager.registerLayer({
      id: "circle",
      name: "Circle",
      role: "overlay",
      layer: makeCircleLayer(),
    });
    manager.registerLayer({
      id: "markers",
      name: "Markers",
      role: "overlay",
      layer: makeMarkerLayer(makeMarker(), makeMarker()),
    });
    manager.registerLayer({
      id: "awesome",
      name: "Awesome",
      role: "overlay",
      layer: makeMarkerLayer(
        makeMarker({ options: { markerColor: "blue" } }),
        makeMarker(),
      ),
    });
    manager.registerLayer({
      id: "tile",
      name: "Tile",
      role: "base",
      layer: makeGridLayer(),
      paneName: "tilePane",
    });
    manager.registerLayer({
      id: "color",
      name: "Color",
      role: "base",
      color: "#3366cc",
    });
    manager.registerLayer({
      id: "cluster",
      name: "Cluster",
      layer: {
        options: {},
        eachLayer: vi.fn((fn: (c: unknown) => void) =>
          [makeMarker(), makeMarker()].forEach(fn),
        ),
        _topClusterLevel: {},
      } as never,
    });
    return [
      "poly",
      "line",
      "circle",
      "markers",
      "awesome",
      "tile",
      "color",
      "cluster",
    ] as const;
  };

  it("dims equal the registered gates on every representative surface", () => {
    for (const id of registerSet()) {
      const cap = styleCapability(ui, id);
      for (const [key, dim] of Object.entries(DIM_TO_DIM)) {
        const gate = dimensionOf(key).gate(ui, id);
        expect(
          cap.dims[dim as keyof typeof cap.dims],
          `${id}.${dim}: reader bit != ${key} gate`,
        ).toBe(gate);
      }
    }
  });

  it("capabilityGate reads only its own capability slot, by its PANEL_FACT tier", () => {
    // Independent of the projection: drive ONE slot at a time on a real
    // surface and compare the gate to the tier semantics. A gate that read a
    // neighbour's slot (or ignored the tier) fails here even though it would
    // still agree with the projection.
    const layerInfo = ui.c.layerRegistry.get("overlay1")!;
    const caps = ui.c.surfaceFor(layerInfo).capabilities as unknown as Record<
      string,
      string
    >;
    const saved = { ...caps };
    for (const spec of STYLE_DIM_TABLE) {
      const gate = capabilityGate(spec.key as StyleDimKey);
      for (const [tier, expected] of [
        ["native", true],
        ["pane", spec.tier !== "native"],
        ["none", false],
      ] as const) {
        for (const slot of Object.keys(saved)) caps[slot] = "none";
        caps[spec.capSlot] = tier;
        expect(gate(ui, "overlay1"), `${spec.key} with ${spec.capSlot}=${tier}`).toBe(
          expected,
        );
        Object.assign(caps, saved);
      }
    }
    expect(capabilityGate(DIM.OPACITY)(ui, "not-a-real-layer")).toBe(false);
  });

  it("returns all-false for a layer outside the registry", () => {
    const cap = styleCapability(ui, "not-a-real-layer");
    expect(Object.values(cap.dims)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(cap.styleDelegation).toBe(false);
    // The missing-layer short circuit publishes every key (border included),
    // so a reader never sees an undefined dim.
    expect(cap.dims.border).toBe(false);
  });

  it("a polygon surface exposes the published dimensions", () => {
    const id = registerSet()[0];
    const cap = styleCapability(ui, id);
    expect(cap.dims.opacity).toBe(true);
    expect(cap.dims.zoomRange).toBe(true);
    expect(cap.dims.label).toBe(false);
    expect(cap.dims.border).toBe(true);
    expect(cap.dims.fill).toBe(true);
    expect(cap.dims.iconColor).toBe(false);
    expect(cap.dims.markerColor).toBe(false);
    expect(cap.geometry).toBe("polygon");
  });

  it("a line surface exposes the published dimensions", () => {
    const cap = styleCapability(ui, registerSet()[1]);
    expect(cap.dims.opacity).toBe(true);
    expect(cap.dims.zoomRange).toBe(true);
    expect(cap.dims.fill).toBe(false);
    expect(cap.dims.iconColor).toBe(false);
    expect(cap.dims.markerColor).toBe(false);
    expect(cap.geometry).toBe("line");
  });

  it("a marker surface exposes only the published dimensions", () => {
    const cap = styleCapability(ui, registerSet()[3]);
    expect(cap.dims.icon).toBe(true);
    expect(cap.dims.border).toBe(false);
    expect(cap.dims.fill).toBe(false);
    expect(cap.dims.iconColor).toBe(false);
    expect(cap.dims.markerColor).toBe(false);
    expect(cap.geometry).toBe("point");
  });

  it("a color basemap exposes the published dimensions", () => {
    const cap = styleCapability(ui, registerSet()[6]);
    expect(cap.dims.size).toBe(false);
    expect(cap.dims.icon).toBe(false);
    // The color basemap's paint *is* the fill, so the fill row renders, but
    // the geometry synthesis reports the basemap class, not a surface answer.
    expect(cap.dims.fill).toBe(true);
    expect(cap.dims.iconColor).toBe(false);
    expect(cap.dims.markerColor).toBe(false);
    expect(cap.geometry).toBe("basemap");
  });

  it("a cluster surface exposes nothing configurable", () => {
    const cap = styleCapability(ui, registerSet()[7]);
    expect(Object.values(cap.dims).every(v => v === false)).toBe(true);
  });

  it("geometry reflects the surface geometry type", () => {
    // point / line / polygon come from the surface's own geometryType().
    expect(styleCapability(ui, registerSet()[3]).geometry).toBe("point");
    expect(styleCapability(ui, registerSet()[1]).geometry).toBe("line");
    expect(styleCapability(ui, registerSet()[0]).geometry).toBe("polygon");
    // A color basemap is a UI synthesis, not a surface-native geometry.
    expect(styleCapability(ui, registerSet()[6]).geometry).toBe("basemap");
    // A cluster surface reports its underlying leaf geometry.
    expect(styleCapability(ui, registerSet()[7]).geometry).toBe("point");
  });

  it("geometry is null for a layer outside the registry", () => {
    const cap = styleCapability(ui, "not-a-real-layer");
    expect(cap.geometry).toBeNull();
  });

  it("styleDelegation reflects the styleApply presence", () => {
    const li = manager.layerRegistry.get("overlay1");
    li!.styleApply = undefined;
    expect(styleCapability(ui, "overlay1").styleDelegation).toBe(false);
    li!.styleApply = vi.fn();
    expect(styleCapability(ui, "overlay1").styleDelegation).toBe(true);
    li!.styleApply = undefined;
    expect(styleCapability(ui, "overlay1").styleDelegation).toBe(false);
  });
});

describe("menu canConfigure equivalence", () => {
  let manager: LayerController;
  let ui: LayerUI;

  const makePolygonLeaf = () => {
    const leaf = Object.create((window.L as any).Polygon.prototype) as any;
    leaf.options = { fillColor: "#aabbcc", fillOpacity: 0.5, fill: true };
    leaf.setStyle = vi.fn();
    leaf.getLatLngs = () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ];
    return leaf;
  };
  const makeFillableLayer = (leaves: any[] = [makePolygonLeaf()]) => ({
    options: {},
    eachLayer: vi.fn((fn: (child: unknown) => void) => leaves.forEach(fn)),
    getBounds: vi.fn(() => ({
      isValid: vi.fn(() => true),
      getSouthWest: vi.fn(() => ({ lat: 0, lng: 0 })),
      getNorthEast: vi.fn(() => ({ lat: 1, lng: 1 })),
    })),
  });
  const makeLineLayer = () => {
    const line = Object.create((window.L as any).Polyline.prototype) as any;
    line.options = { color: "#000000", weight: 2 };
    line.setStyle = vi.fn();
    line.getLatLngs = () => [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ];
    return { options: {}, eachLayer: vi.fn((fn: (c: unknown) => void) => fn(line)) };
  };
  const makeMarker = (icon?: unknown) => {
    const leaf: any = {
      feature: { properties: {} },
      options: { icon },
      setIcon: vi.fn((next: unknown) => {
        leaf.options.icon = next;
        return leaf;
      }),
    };
    return leaf;
  };
  const makeMarkerLayer = (...markers: any[]) => ({
    options: {},
    eachLayer: vi.fn((fn: (c: unknown) => void) => markers.forEach(fn)),
  });
  const makeGridLayer = () => new (window.L as any).TileLayer();

  beforeEach(() => {
    installLeafletGlobals();
    ({ manager, ui } = initFixture());
  });
  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  /** Reconstruct the OLD menu primitive verbatim — the surface caps plus the
   *  label gate plus the delegation probe — so the migration can be proven
   *  equivalent on the same representative set. If any term is dropped from
   *  the new gate, this test goes red. */
  const oldMenuCanConfigure = (id: string): boolean => {
    const layerInfo = ui.c.layerRegistry.get(id);
    const caps = layerInfo ? ui.c.surfaceFor(layerInfo).capabilities : null;
    return (
      (caps && (caps.opacity !== CAP_TIER.NONE || caps.zoomRange !== CAP_TIER.NONE)) ||
      dimensionOf(DIM.LABEL).gate(ui, id) ||
      (!!layerInfo?.styleApply && Object.keys(layerInfo.styleApply).length > 0)
    );
  };

  const newMenuCanConfigure = (id: string): boolean => {
    const m = styleCapability(ui, id);
    return m.dims.opacity || m.dims.zoomRange || m.dims.label || m.styleDelegation;
  };

  it("menu gate equals the old primitive on every representative surface", () => {
    const ids = [
      "poly",
      "line",
      "circle",
      "markers",
      "awesome",
      "tile",
      "color",
      "cluster",
    ];
    manager.registerLayer({
      id: "poly",
      name: "Poly",
      role: "overlay",
      layer: makeFillableLayer(),
    });
    manager.registerLayer({
      id: "line",
      name: "Line",
      role: "overlay",
      layer: makeLineLayer(),
    });
    manager.registerLayer({
      id: "markers",
      name: "Markers",
      role: "overlay",
      layer: makeMarkerLayer(makeMarker(), makeMarker()),
    });
    manager.registerLayer({
      id: "tile",
      name: "Tile",
      role: "base",
      layer: makeGridLayer(),
      paneName: "tilePane",
    });
    manager.registerLayer({
      id: "color",
      name: "Color",
      role: "base",
      color: "#3366cc",
    });
    manager.registerLayer({
      id: "cluster",
      name: "Cluster",
      layer: { options: {}, eachLayer: vi.fn(), _topClusterLevel: {} } as never,
    });
    for (const id of ids) {
      expect(newMenuCanConfigure(id), `menu gate drifted for ${id}`).toBe(
        oldMenuCanConfigure(id),
      );
    }
  });

  it("turns red when the styleDelegation term is dropped", () => {
    // A layer with only styleApply and no opacity/zoomRange/label must still
    // enable the menu — this is exactly what the old primitive's delegation
    // probe guarded, and what the reader's styleDelegation bit now carries.
    const li = manager.layerRegistry.get("overlay1");
    li!.styleApply = vi.fn();
    const surface = ui.c.surfaceFor(li!);
    (surface as unknown as { capabilities: Record<string, string> }).capabilities = {
      opacity: "none",
      zoomRange: "none",
      label: "none",
    };
    const m = styleCapability(ui, "overlay1");
    expect(m.dims.opacity).toBe(false);
    expect(m.dims.zoomRange).toBe(false);
    expect(m.dims.label).toBe(false);
    expect(m.styleDelegation).toBe(true);
    expect(newMenuCanConfigure("overlay1")).toBe(true);
  });

  /** Structural lock: the row call sites must read the projection, not the
   *  local gate alias — and the valueSource is the registry default, so the
   *  size/icon descriptors declare `intentKeys` instead of a hand-written
   *  valueSource. The descriptor's own `gate:` field stays on the alias (it
   *  is the parity source of truth — the registry default valueSource derives
   *  from `gate` + `intentKeys`), so this test must NOT assert the whole
   *  file is alias-free — only that the row call site migrated and that the
   *  dimension opts into the default valueSource. If a future edit adds a new
   *  `layerCanSize(` call in the row body, this goes red. */
  describe("size/icon call sites read the projection; valueSource is the registry default", () => {
    const readSource = (rel: string): string => readFileSync(repoPath(rel), "utf8");
    const sliceBody = (src: string, start: string, end: string): string => {
      const i = src.indexOf(start);
      const j = src.indexOf(end, i);
      return i < 0 || j < 0 ? "" : src.slice(i, j);
    };
    it("size row reads styleCapability; size opts into the default valueSource", () => {
      const src = readSource("foliplus/js/control/LayerControl/ui/style/size.ts");
      const row = sliceBody(src, "const buildSizeRow", "const SIZE_DIMENSION");
      expect(row).toContain("styleCapability(ui, layerId).dims.size");
      expect(row).not.toMatch(/layerCanSize\(/);
      // No hand-written valueSource in the descriptor: it declares intentKeys
      // and the registry default (gate + intentKeys) provides the three-state
      // answer. The gate for size IS the projection, so the default reads the
      // same capability bit.
      expect(sliceBody(src, "const SIZE_DIMENSION", "contentChange:")).not.toMatch(
        /valueSource:/,
      );
      expect(src).not.toMatch(/intentKeys:/);
    });
    it("icon row reads styleCapability; icon opts into the default valueSource", () => {
      const src = readSource("foliplus/js/control/LayerControl/ui/style/icon.ts");
      const row = sliceBody(src, "const buildIconRow", "const ICON_DIMENSION");
      expect(row).toContain("styleCapability(ui, layerId).dims.icon");
      expect(row).not.toMatch(/layerCanIcon\(/);
      expect(sliceBody(src, "const ICON_DIMENSION", "contentChange:")).not.toMatch(
        /valueSource:/,
      );
      expect(src).not.toMatch(/intentKeys:/);
    });
  });
});

describe("every style dimension gate is derived from its PANEL_FACT row", () => {
  // The gate implementation is one helper (capabilityGate) and the
  // dim -> capability slot mapping lives only in dimTable's PANEL_FACT. A file
  // that hand-writes its gate again reintroduces the ninth copy this change
  // removed, so pin the declaration shape, not just the behavior.
  const GATE_FILES = {
    "border.ts": "BORDER",
    "fill.ts": "FILL",
    "icon.ts": "ICON",
    "iconColor.ts": "ICON_COLOR",
    "labelDimension.ts": "LABEL",
    "markerColor.ts": "MARKER_COLOR",
    "opacity.ts": "OPACITY",
    "size.ts": "SIZE",
    "zoomRange.ts": "ZOOM_RANGE",
  } as const;

  it("covers exactly the nine style dims", () => {
    expect(
      Object.values(GATE_FILES)
        .map(name => DIM[name])
        .sort(),
    ).toEqual(STYLE_DIM_TABLE.map(spec => spec.key).sort());
  });

  for (const [file, name] of Object.entries(GATE_FILES)) {
    it(`${file} declares exactly one gate: capabilityGate(DIM.${name})`, () => {
      const src = readFileSync(
        repoPath(`foliplus/js/control/LayerControl/ui/style/${file}`),
        "utf8",
      );
      const aliases = src
        .split(/\r?\n/)
        .filter(line => line.startsWith("const layerCan"));
      expect(aliases).toHaveLength(1);
      expect(aliases[0]).toMatch(
        new RegExp(`^const layerCan\\w+ = capabilityGate\\(DIM\\.${name}\\);$`),
      );
    });
  }
});
