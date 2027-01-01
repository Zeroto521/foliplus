// Wall-clock gate for LayerControl/label/index.ts — the label replay
// (renderLabels) a content change runs. Attribution for `test/js/perf/` (the
// boundary is spelled out in perf/collision.test.ts): real elapsed time, vitest
// process. The functional half (coalescing, gates, teardown, flush) lives in
// test/js/control/LayerControl/ui/style/label.test.ts, and the per-face coverage in
// test/js/control/LayerControl/ui/lifecycle.test.ts.
//
// The gate is RELATIVE, not absolute. The old bar was a flat 20ms per rebuild,
// and it measured the host, not the code: this rebuild takes ~4.5ms on an idle
// box, 22.6ms while other builds were running on it, and 26.55ms with a 16-core
// burner saturated — so the bar failed while the code was untouched. What the
// per-layer replay exists to keep is a *ratio*: one layer's content replay must
// stay far cheaper than the paint-then-refresh-all round it replaced
// (renderLabels' own comment: "one final paint of this layer's canvas, never a
// paint-[]-then-refresh-all pair"). That naive round is still reachable through
// the map's own event contract — the settled-zoom repaint (zoomend → showLabels
// → refresh) plans and paints EVERY label canvas — so both sides are timed in
// the same process, on the same map, back to back: both are synchronous and
// CPU-bound, host speed and scheduler contention scale them together, and only
// their ratio is asserted.
//
// Estimator: the best block of per-side fastest samples. Wall-clock noise here
// is one-sided: a GC pause or a preemption slice only ADDS time to whichever
// side it lands on, and performance.now never runs backwards, so an observed
// ratio sits at or below the true one. The old median of per-round ratios
// inherited the pause distribution instead of rejecting it, and allocation
// asymmetry biased it: one repaint allocates ~12 layers' worth of candidates
// while one replay allocates one, so GC lands on the repaint window more often
// than on the replay window. Measured on an unchanged build: ten independent
// processes gave medians of 3.7–21.4× at n=500 (one red at 3.7×) and 4.3–33.7×
// at n=2000, while per-side fastest samples in the same processes read ~5–6×.
// CI run 50619694223 read 4.2× and 4.0× and went red. Per-side minima are the
// least contaminated observation of each side, and one block keeps both minima
// from the same few hundred ms of host state, so their ratio cannot mix a fast
// epoch of one side with a slow epoch of the other. The largest of several
// block ratios is the best available lower bound on the true ratio.
//
// The mock canvas retains every planned array it is handed unless the test
// drops them, so the timed loop settles them each round: otherwise the heap
// grows monotonically for the whole measurement and major GCs land inside the
// timed rounds (measured: repaint p50 11ms → 170ms+ on an unchanged build).
//
// REPAINT_DIVISOR = 4 is unchanged. Healthy fastest-sample ratios measure
// ~5–6× without coverage and ~4.6–5.6× under the v8 coverage CI runs (median
// ~4.9 over twenty runs), so the gate keeps ≈1.2–1.5× margin; a replay that
// regresses 2× lands at ~2.4–2.7× and fails, and the documented fall-back
// (0.9–1.4×) fails by a wide margin. Do not tighten the divisor to chase
// resolution: with a ~5× ratio a tighter bar spends the margin fall-back
// detection needs.
//
// jsdom + stub canvas is a LOWER bound: real canvas painting costs more, so the
// absolute ms is not a browser promise. Nothing here asserts one.
//
// Known boundary: a host whose clock does not advance skips the timing
// assertion at runtime (ctx.skip), so that run contributes no timing sample.
// The skip is deliberate (not a CI opt-out) and the functional suites still
// cover the code; this header records it so the gap is not silently lost.
import { describe, expect, it, vi } from "vitest";
import { LabelManager } from "#control/LayerControl/label/index.js";
import { BUDGETS } from "#script/budget.mjs";

const mocks = vi.hoisted(() => {
  const instances: any[] = [];

  class MockCanvas {
    paint = vi.fn();
    setVisible = vi.fn();
    destroy = vi.fn();
    setLayerAlpha = vi.fn();
    constructor() {
      instances.push(this);
    }
  }
  return { MockCanvas, instances };
});
vi.mock("#control/LayerControl/label/canvas.js", () => ({
  LabelCanvas: mocks.MockCanvas,
}));

/** How many labelled layers the map carries. The repaint side is one plan +
 *  paint per layer, so this sets the baseline's size — and with it the ratio a
 *  healthy replay shows (measured, see the header). Twelve dense layers is a
 *  heavy but real session; the point is a map whose full repaint is worth
 *  avoiding, not the largest one the code survives. */
const LAYER_COUNT = 12;

/** How much cheaper than one full repaint a single layer's replay has to be.
 *  Fastest-sample ratios measure ~5–6× (~4.6–5.6× under CI coverage), so this
 *  keeps ≈1.2–1.5× margin; see the header for why the old median estimator
 *  read higher and why that was not headroom. */
const REPAINT_DIVISOR = BUDGETS.perf.labelReplayDivisor;

/** Rounds per block and blocks per density. A round buys a paired sample;
 *  the fastest sample of each side inside a block is the least contaminated
 *  estimate of that side, and the block keeps both minima in one host epoch.
 *  Blocks are the cheap part (a block at n=2000 is ~100 ms) and the gate takes
 *  the best one, so more blocks only widen the chance of observing a clean
 *  epoch; a real regression is red in every block. */
const ROUNDS = 15;
const BLOCKS = 9;

/** Per-block repaint/replay ratios of the fastest sample on each side.
 *
 *  Timing both in the same round is what makes the ratio independent of load:
 *  one contention window applies to both, so it cancels. `settle` drops the
 *  mock canvas's retained plans between rounds (see the header), and the order
 *  alternates so a pause caused by the first side's allocations is charged to
 *  the second side only half the time. */
const blockRatios = (
  repaint: () => void,
  replay: () => void,
  settle: () => void,
): number[] => {
  const ratios: number[] = [];
  for (let block = 0; block < BLOCKS; block++) {
    const repaints: number[] = [];
    const replays: number[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      settle();
      if ((block * ROUNDS + i) % 2 === 0) {
        const t0 = performance.now();
        repaint();
        const t1 = performance.now();
        replay();
        const t2 = performance.now();
        repaints.push(t1 - t0);
        replays.push(t2 - t1);
      } else {
        const t0 = performance.now();
        replay();
        const t1 = performance.now();
        repaint();
        const t2 = performance.now();
        repaints.push(t2 - t1);
        replays.push(t1 - t0);
      }
    }
    ratios.push(Math.min(...repaints) / Math.min(...replays));
  }
  return ratios;
};

/** A map with LAYER_COUNT labelled layers of `n` point features each.
 *
 *  Every anchor projects to the same container point: the worst case for the
 *  collision sweep, which keeps the measurement on the plan rather than on the
 *  projection call. `zoomend` is captured because that is the public path to a
 *  full repaint — a settled zoom asks every canvas to re-plan, which is exactly
 *  the naive round the per-layer replay replaced. */
const makeMap = (n: number) => {
  const firstCanvas = mocks.instances.length;
  const container = document.createElement("div");
  Object.defineProperty(container, "clientWidth", {
    value: 800,
    configurable: true,
  });
  Object.defineProperty(container, "clientHeight", {
    value: 600,
    configurable: true,
  });
  const panes: Record<string, HTMLElement> = {};
  const handlers: Record<string, Array<() => void>> = {};
  const mapPane = document.createElement("div");
  const map: any = {
    getContainer: () => container,
    getPane: (name: string) => (panes[name] ??= document.createElement("div")),
    createPane: (name: string) => (panes[name] ??= document.createElement("div")),
    getPanes: () => ({ mapPane }),
    latLngToContainerPoint: () => ({ x: 10, y: 10 }),
    hasLayer: () => true,
    on: (event: string, fn: () => void) => {
      for (const name of event.split(" ")) (handlers[name] ??= []).push(fn);
    },
    off: () => {},
  };

  const groups: Record<string, any> = {};
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const id = `L${layer}`;
    const leaves = Array.from({ length: n }, (_, i) => ({
      options: {},
      feature: { properties: { name: `p${layer}_${i}` } },
      getLatLng: () => ({ lat: 1 + i * 1e-4, lng: 2 }),
    }));
    groups[id] = {
      options: {},
      eachLayer: (fn: (leaf: any) => void) => leaves.forEach(fn),
    };
  }

  const mgr = new LabelManager({
    config: window.CONFIG,
    map,
    layerFind: (id: string) => groups[id] ?? null,
  });
  for (const id of Object.keys(groups)) {
    mgr.setConfig(id, { ...mgr.defaultConfig(), isShown: true, field: "name" });
    // Builds that layer's canvas and its first plan.
    mgr.renderLabels(id);
  }

  const repaint = () => {
    for (const fn of handlers.zoomend ?? []) fn();
  };
  return { mgr, repaint, canvases: mocks.instances.slice(firstCanvas) };
};

describe("label replay cost", () => {
  it(
    "one layer's content replay stays far cheaper than a full label repaint",
    { timeout: 300_000 },
    ctx => {
      for (const n of [500, 2000]) {
        const { mgr, repaint, canvases } = makeMap(n);

        // A clock that cannot advance cannot support a timing assertion — the
        // one hard skip, and deliberately not a `process.env.CI` opt-out: a
        // loaded CI is exactly where the old absolute gate used to fail.
        const probe = performance.now();
        repaint();
        if (performance.now() === probe) {
          ctx.skip("performance.now() did not advance; this host cannot time");
        }

        // Warm both public paths before the timed rounds: four untimed
        // repaint/replay pairs settle JIT inlining and first-use GC, so the
        // timed rounds measure the steady state rather than cold-start
        // asymmetry on a shared CI runner.
        for (let i = 0; i < 4; i++) {
          repaint();
          mgr.renderLabels("L0");
        }

        // Structure before timing: the ratio only means something while each
        // side still does its documented work. Two ways to make this gate green
        // by doing less — both measured as passing before these guards existed:
        // an empty replay (show=false / missing field / gone layer plans
        // nothing, yet measures `176.7×`) and a half-sized baseline (a repaint
        // restricted to 6 of the 12 layers reads `5.85×`). The flat assertions
        // below are what makes those two silent, not slower.
        const clearPaints = () => canvases.forEach(c => c.paint.mockClear());
        const painted = () => canvases.filter(c => c.paint.mock.calls.length > 0);
        const paints = () =>
          canvases.reduce((sum, c) => sum + c.paint.mock.calls.length, 0);

        clearPaints();
        const replayed = mgr.renderLabels("L0");
        expect(replayed.length, "the replay must plan every label of its layer").toBe(
          n,
        );
        expect(
          canvases.length,
          "the replay must reuse its canvas, not rebuild one",
        ).toBe(LAYER_COUNT);
        expect(painted(), "the replay must paint exactly one canvas").toHaveLength(1);
        expect(paints(), "the replay must paint that canvas once").toBe(1);
        expect(
          painted()[0].paint.mock.calls[0][0].length,
          "the replay must hand a non-empty plan to its canvas",
        ).toBeGreaterThan(0);

        clearPaints();
        repaint();
        expect(
          painted(),
          "the baseline must repaint every layer's canvas",
        ).toHaveLength(LAYER_COUNT);
        expect(paints(), "the baseline is one paint per layer").toBe(LAYER_COUNT);
        expect(
          canvases.every(c => c.paint.mock.calls[0][0].length > 0),
          "the baseline must hand a non-empty plan to every canvas",
        ).toBe(true);

        const blocks = blockRatios(repaint, () => mgr.renderLabels("L0"), clearPaints);
        const ratio = Math.max(...blocks);
        console.log(
          `[perf] label replay n=${n}: ${ratio.toFixed(1)}x cheaper than a full repaint (blocks: ${blocks
            .map(r => r.toFixed(1))
            .join(", ")})`,
        );
        expect(
          ratio,
          `one layer's replay must stay ${REPAINT_DIVISOR}× cheaper than one settled-zoom repaint of all ${LAYER_COUNT} layers; got ${ratio.toFixed(1)}× (blocks: ${blocks
            .map(r => r.toFixed(1))
            .join(", ")})`,
        ).toBeGreaterThanOrEqual(REPAINT_DIVISOR);
      }
    },
  );
});
