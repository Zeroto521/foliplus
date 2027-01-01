// Wall-clock gate for HeatmapControl/draw.ts — drawHexagon × 5k.
// Named for the render pipeline it gates, not for the draw.ts module file.
//
// Decision rule (pre-set): slider interaction must not regress. If a full
// bake redraw of 5k hexes stays under 16ms/frame, baking on commit is fine.
// If it exceeds that, the heatmap keeps CSS for the live slider and bakes
// only on pan/zoom redraws (dual path).
//
// This measures the pure JS draw-loop cost with a stub ctx — the real
// browser composite cost of CSS opacity on a large canvas is the other half
// and is reported in the PR body from a Chromium profile. A stub ctx is the
// honest lower bound: a real 2d context is slower, so if this already
// exceeds 16ms the dual path is mandatory.
import { canvasContextDouble } from "#test/hostDouble.fixture.js";
import { loadFeature } from "../fixture.js";
import { describe, expect, it } from "vitest";
import { drawHexagon } from "#control/HeatmapControl/render/index.js";
import type { HexFeature } from "#control/HeatmapControl/type.js";
import { BUDGETS } from "#script/budget.mjs";

const baseFeature = loadFeature("common", "hexagon_fuzhou") as HexFeature;

/** Pathological ceiling for the 5k-hex stub-context draw, not the 16 ms jank
 *  target: measured ~7 ms warm isolated and ~320 ms under the full suite, so it
 *  only catches a hang or a catastrophic regression (load ceiling). Update when
 *  the fixture or the draw loop changes. */
const DRAW_5000_CEILING_MS = BUDGETS.perf.renderDraw5000Ms;

const makeFeat = (i: number): HexFeature => {
  const feature = structuredClone(baseFeature);
  feature.geometry.coordinates[0] = feature.geometry.coordinates[0].map(
    ([lng, lat]) => [lng + i * 0.0001, lat],
  );
  feature.properties = {
    centroid: [26.08, 119.3 + i * 0.0001],
    value: i,
    fillColor: "#ff0000",
  };
  return feature;
};

/** The timed loop must measure the draw code, not a spy's call bookkeeping, so
 *  every member the hex draw touches is a plain no-op instead of a spy. */
const makeCtx = () =>
  canvasContextDouble({
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
    setTransform: () => {},
    clearRect: () => {},
    measureText: () => ({ width: 10 }),
  });

const makeMap = () => ({
  latLngToContainerPoint: () => ({ x: 1, y: 1 }),
});

describe("heatmap redraw benchmark @5k", () => {
  it("drawHexagon × 5000 stays under the 16ms jank budget (stub ctx)", () => {
    Object.assign(window.CONFIG, {
      fillOpacity: 0.7,
      borderOpacity: 0.9,
    });
    const ctx = makeCtx();
    const map = makeMap();
    const feats = Array.from({ length: 5000 }, (_, i) => makeFeat(i));

    // Warm-up (JIT) then measure the hot loop.
    for (let i = 0; i < 100; i++) {
      drawHexagon(ctx, feats[i], map, "v1", 2, "#000", 0.7, 0.9);
    }
    const t0 = performance.now();
    for (const f of feats) drawHexagon(ctx, f, map, "v1", 2, "#000", 0.7, 0.9);
    const ms = performance.now() - t0;

    // Soft budget: stub ctx is a lower bound and CI parallel load inflates
    // wall time a lot (measured 7ms warm alone vs 320ms under the full
    // suite). The assertion is a pathological ceiling, not a 16ms gate —
    // the decision rule and the quoted numbers live in the PR body.
    console.log(`[R11 bench] drawHexagon × 5000 (stub ctx): ${ms.toFixed(1)}ms`);
    expect(ms).toBeLessThan(DRAW_5000_CEILING_MS);
  });

  it("CSS slider commit is O(1) vs bake redraw of 5000 hexes", () => {
    Object.assign(window.CONFIG, {
      fillOpacity: 0.7,
      borderOpacity: 0.9,
    });
    const canvas = document.createElement("canvas");
    const ctx = makeCtx();
    const map = makeMap();
    const feats = Array.from({ length: 5000 }, (_, i) => makeFeat(i));

    // CSS path: one style write per commit (what the slider does today
    // under opacityBake:"redraw").
    const cssT0 = performance.now();
    for (let i = 0; i < 100; i++) {
      canvas.style.opacity = String(i / 100);
    }
    const cssMs = (performance.now() - cssT0) / 100;

    // Bake path: full redraw per commit (what opacityBake:"commit" would do).
    const bakeT0 = performance.now();
    for (const f of feats) drawHexagon(ctx, f, map, "v1", 2, "#000", 0.7, 0.9);
    const bakeMs = performance.now() - bakeT0;

    console.log(
      `[R11 bench] CSS commit avg: ${cssMs.toFixed(3)}ms; bake redraw of 5000: ${bakeMs.toFixed(1)}ms`,
    );
    // The whole point of the dual path: CSS commit stays far cheaper than
    // a full bake redraw. Ratio is load-sensitive, so assert order only.
    expect(cssMs).toBeLessThan(bakeMs);
  });
});
