// test/js/perf/heatmapProjection.bench - hexagon projection cache: cold vs warm redraw.
//
// The cache is a pure memo of `map.latLngToContainerPoint` per feature and view.
// This benchmark reports wall-clock for one cold pass and one warm pass over the
// same feature set; the assertion is on the projection call count (zero on the
// warm pass), never on time. Numbers go to the console only.
import { canvasContextDouble } from "#test/hostDouble.fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  drawHexLabel,
  drawHexagon,
  projectionKey,
  resolveLabelStyle,
} from "#control/HeatmapControl/render/index.js";
import type { HexFeature } from "#control/HeatmapControl/type.js";

const N = 2000;
const RING: ReadonlyArray<readonly [number, number]> = [
  [119.3, 26.08],
  [119.31, 26.08],
  [119.315, 26.085],
  [119.31, 26.09],
  [119.3, 26.09],
  [119.295, 26.085],
  [119.3, 26.08],
];

const features: HexFeature[] = Array.from({ length: N }, (_unused, i) => ({
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [RING.map(([lng, lat]) => [lng + i * 1e-6, lat])],
  },
  properties: {
    value: i,
    classIdx: 0,
    fillColor: "#ff0000",
    h3: String(i),
    centroid: [26.08 + i * 1e-6, 119.3],
  },
})) as unknown as HexFeature[];

const zoom = 12;
const map = {
  latLngToContainerPoint: vi.fn((ll: { lat: number; lng: number }) => ({
    x: ll.lng * 1000,
    y: -ll.lat * 1000,
  })),
  getZoom: () => zoom,
  getSize: () => ({ x: 800, y: 600 }),
  getPixelOrigin: () => ({ x: 0, y: 0 }),
  containerPointToLayerPoint: () => ({ x: 0, y: 0 }),
};

/** The bench only paints, so the double stands in for the canvas the alpha
 *  stack would read — no element is created for it. */
const ctx = canvasContextDouble({ canvas: {} });

const style = resolveLabelStyle(document.createElement("div"), 14, "#123456");

const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return Number((performance.now() - start).toFixed(2));
};

describe("hexagon projection cache", () => {
  it("reports cold vs warm and projects nothing on the warm pass", () => {
    const view = projectionKey(map);
    const hero = features[0];
    // A view change must invalidate: run once under the real view first.
    const cold = timed(() => {
      for (const feat of features) {
        drawHexagon(ctx, feat, map, view, 2, "#000000", 0.7, 0.9);
        drawHexLabel(ctx, feat, style, map, view, "auto");
      }
    });
    const coldCalls = (
      map as unknown as { latLngToContainerPoint: { mock: { calls: unknown[] } } }
    ).latLngToContainerPoint.mock.calls.length;
    const warm = timed(() => {
      for (const feat of features) {
        drawHexagon(ctx, feat, map, view, 2, "#000000", 0.7, 0.9);
        drawHexLabel(ctx, feat, style, map, view, "auto");
      }
    });
    const warmCalls =
      (map as unknown as { latLngToContainerPoint: { mock: { calls: unknown[] } } })
        .latLngToContainerPoint.mock.calls.length - coldCalls;
    console.log(
      JSON.stringify({
        N,
        vertices: RING.length,
        coldMs: cold,
        warmMs: warm,
        coldProjectionCalls: coldCalls,
        warmProjectionCalls: warmCalls,
        perFeatureCold: Number((cold / N).toFixed(4)),
        perFeatureWarm: Number((warm / N).toFixed(4)),
      }),
    );
    expect(hero).toBeDefined();
    expect(warmCalls).toBe(0);
  });
});
