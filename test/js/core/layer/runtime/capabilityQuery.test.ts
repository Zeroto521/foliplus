import { describe, expect, it, vi } from "vitest";
import {
  deriveLayerKind,
  findLayer,
  isLayerInPanes,
  paintsAtZoom,
} from "#core/layer/index.js";

describe("findLayer", () => {
  it("resolves a layer from map._layers", () => {
    const layer = {};
    const map = { _layers: { foo: layer } };
    expect(findLayer(map as never, "foo")).toBe(layer);
  });

  it("resolves a layer from a window global", () => {
    const layer = {};
    (window as unknown as Record<string, unknown>).myLayer = layer;
    expect(findLayer({} as never, "myLayer")).toBe(layer);
    delete (window as unknown as Record<string, unknown>).myLayer;
  });

  it("returns null when the layer is unknown", () => {
    expect(findLayer({} as never, "nope")).toBeNull();
  });

  it("returns null when no browser window exists", () => {
    // The lookup is also imported by non-DOM Node entry points; without the
    // guard the window id read would throw before the map lookup could answer.
    vi.stubGlobal("window", undefined);
    let found: L.Layer | null;
    try {
      found = findLayer({} as never, "myLayer");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(found).toBeNull();
  });
});

describe("paintsAtZoom", () => {
  const makeMap = (zoom: number) =>
    ({
      getZoom: () => zoom,
      hasLayer: (layer: L.Layer) => layer !== null,
    }) as unknown as L.Map;

  it("returns false for a layer not on the map", () => {
    const map = { getZoom: () => 3, hasLayer: () => false } as unknown as L.Map;
    const layer = { options: {} } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(false);
  });

  it("returns false when the zoom is below the layer's minZoom", () => {
    const map = makeMap(1);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(false);
  });

  it("returns false when the zoom is above the layer's maxZoom", () => {
    const map = makeMap(5);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(false);
  });

  it("returns true when the zoom is inside the layer's range", () => {
    const map = makeMap(3);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(true);
  });

  it("skips the range check for layers without minZoom/maxZoom", () => {
    const map = makeMap(7);
    const layer = { options: {} } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(true);
  });

  it("checks each endpoint independently — minZoom without maxZoom", () => {
    const map = makeMap(5);
    const layer = { options: { minZoom: 3 } } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(true);
    const low = makeMap(2);
    expect(paintsAtZoom(low, layer)).toBe(false);
  });

  it("checks each endpoint independently — maxZoom without minZoom", () => {
    const map = makeMap(2);
    const layer = { options: { maxZoom: 3 } } as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(true);
    const high = makeMap(4);
    expect(paintsAtZoom(high, layer)).toBe(false);
  });

  it("treats a null layer as not painting", () => {
    const map = makeMap(3);
    expect(paintsAtZoom(map, null)).toBe(false);
  });

  it("handles a layer with no options object (no declared range)", () => {
    const map = makeMap(7);
    const layer = {} as L.Layer;
    expect(paintsAtZoom(map, layer)).toBe(true);
  });
});

describe("isLayerInPanes", () => {
  const leafWithPane = (pane?: string) => ({ options: { pane } }) as unknown as L.Layer;

  it("matches a leaf whose options.pane is in the list", () => {
    const match = isLayerInPanes(["overlayPane", "measure"]);
    expect(match(leafWithPane("overlayPane"))).toBe(true);
  });

  it("rejects a leaf whose options.pane is not in the list", () => {
    const match = isLayerInPanes(["overlayPane"]);
    expect(match(leafWithPane("measure"))).toBe(false);
  });

  it("rejects a leaf with no options.pane", () => {
    const match = isLayerInPanes(["overlayPane"]);
    expect(match(leafWithPane())).toBe(false);
  });

  it("rejects a leaf with no options at all", () => {
    const match = isLayerInPanes(["overlayPane"]);
    expect(match({} as unknown as L.Layer)).toBe(false);
  });

  it("matches nothing against an empty pane list", () => {
    const match = isLayerInPanes([]);
    expect(match(leafWithPane("overlayPane"))).toBe(false);
  });
});

describe("kind derivation", () => {
  it("a declared kind wins over every derived source", () => {
    expect(deriveLayerKind({ kind: "cluster", color: "#fff" })).toBe("cluster");
    expect(deriveLayerKind({ color: "#fff", custom: {} })).toBe("solid");
    expect(deriveLayerKind({ custom: {}, canvas: true })).toBe("custom");
    expect(deriveLayerKind({ canvas: true })).toBe("canvas");
  });

  it("an unknown or absent carrier falls back to vector", () => {
    expect(deriveLayerKind({ layer: {} as L.Layer })).toBe("vector");
    expect(deriveLayerKind({})).toBe("vector");
  });
});
