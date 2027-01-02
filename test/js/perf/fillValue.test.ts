// Wall-clock benchmark for the value-based fill dimension - 6k leaves x
// 60 ticks, the same fixture shape as the #565 fill scheduler work.
//
// Both modes enter through the production replay path - replayFillState,
// whose intent scan hands each stored fill to applyFillToLayer, which resolves
// the mode and delegates to applyValueFill for the value mode -
// so the numbers are what the panel actually pays: areal probe, style bag,
// highlight pin. No hand-written walk that skips them.
// The two modes are timed in the same run, interleaved one tick at a time,
// so a warm/cold ordering cannot manufacture the ratio.
//
// The value mode is 2 walks per tick (collect then apply) against solid's 1,
// but both modes write one setStyle per leaf. A restore followed by a commit
// would have doubled the DOM and SVG attribute work on top of the walk, and
// the write count below is where that is ruled out.
//
// The wall-clock ceilings are deliberately generous: jsdom timings here
// move ~10x between an isolated run and a full-suite run with 197
// workers, so only the write count and the value/solid ratio are hard
// assertions. The absolute numbers are reported for the PR body, not
// for the gate.
//
// Methodology matches #565:
//   - warm-up loop, then 60 individually timed ticks; the estimator is the
//     mean wall clock per tick, because contention across full-suite runs
//     inflates tails and a mean is more stable than a min for a small-N loop.
//   - setStyle is a spy, so walk and setStyle counts are observable and the
//     wall clock is not corrupted by a real Leaflet SVG/canvas render. jsdom
//     renders nothing, so this is the honest lower bound (a real browser
//     composite is the other half - reported separately in the PR body when
//     a Chromium profile is available).
//   - clearSpies between ticks keeps the call history from growing across the
//     6k x 60 sweep.
//
// Naming: the file stem names the module under test (fillValue),
// consistent with the collision / render perf siblings.
import { makeLayerUiMock } from "#test/fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ValueConfig } from "#core/layer/index.js";
import { METHOD } from "#core/value/index.js";
import { replayFillState } from "#control/LayerControl/ui/style/fill.js";
import { walkFillLeaves } from "#control/LayerControl/ui/style/styleBag.js";
import { BUDGETS } from "#script/budget.mjs";

const N_LEAVES = 6000;
const TICKS = 60;
const WARMUP = 10;

/** Load ceilings, not regression budgets: jsdom timings move ~10x between an
 *  isolated run and a full suite, so these only catch a pathological stall.
 *  Measured isolated/loaded: 22/305 ms solid, 3.3/48 ms collect. The hard
 *  assertions are the per-leaf write count and the value/solid ratio. The
 *  ceilings live in script/budget.json (perf.fillValue.*) and update when the
 *  fixture or the load model changes. */
const SOLID_AVG_CEILING_MS = BUDGETS.perf.fillValue.solidAvgCeilingMs;
const COLLECT_AVG_CEILING_MS = BUDGETS.perf.fillValue.collectAvgCeilingMs;

/** Value/solid ratio ceiling: the extra collect walk must stay under this
 *  multiple of the solid-mode tick. */
const VALUE_SOLID_RATIO_MAX = BUDGETS.perf.fillValue.ratioMax;

/** One coordinate ring. walkFillLeaves gates on the same areal probe
 *  layerCanFill uses, and a leaf with neither a ring nor a radius would fall
 *  out of the walk rather than being measured. */
const RING: unknown[] = [
  [
    { lat: 0, lng: 0 },
    { lat: 1, lng: 0 },
    { lat: 0, lng: 1 },
  ],
];

/** The style write a leaf spy records. */
type StyleWrite = { fillColor?: string; fillOpacity?: number; fill?: boolean };

/** Stub Leaflet leaf carrying a numeric feature.properties.value. The spy
 *  is given an explicit call signature - a bare vi.fn() infers
 *  Mock<Procedure | Constructable>, which TypeScript refuses to call. */
type Leaf = {
  feature: { properties: { value: number }; geometry: { type: string } };
  options: Record<string, unknown>;
  getLatLngs: () => unknown[];
  setStyle: ReturnType<typeof vi.fn<(style: StyleWrite) => void>>;
  on: ReturnType<typeof vi.fn>;
};

const makeLeaf = (i: number): Leaf => ({
  feature: { properties: { value: i * 3.7 }, geometry: { type: "Polygon" } },
  options: { fillColor: "#3388ff", fillOpacity: 0.2, fill: true },
  getLatLngs: () => RING,
  setStyle: vi.fn<(style: StyleWrite) => void>(),
  on: vi.fn(),
});

/** Flat feature group - every leaf is a direct child, so the walk cost is
 *  the leaf count rather than the container's recursion overhead. */
const leaves: Leaf[] = Array.from({ length: N_LEAVES }, (_, i) => makeLeaf(i));
const layer = {
  eachLayer: (fn: (layer: unknown) => void) => leaves.forEach(l => fn(l)),
  leaves,
};

/** The live intent table both modes read through getIntent. Only the keys a
 *  test sets are answered, so the mode under measurement is the one it names
 *  and nothing else leaks into the write. */
let intents: Record<string, unknown> = {};
const ui = makeLayerUiMock({
  c: {
    layerRegistry: new Map([["overlay1", { id: "overlay1", layer }]]),
    findLayer: () => layer,
    label: {
      collectFields: () => [{ name: "value", isNumeric: true }],
      invalidateResolvedField: () => {},
    },
  },
  intentStore: { get: (_id: string, key: string) => intents[key] },
  label: { collectFields: () => [], invalidateResolvedField: () => {} },
});

/** Clear every leaf's spies between ticks so the call history cannot grow
 *  across the 6k x 60 sweep. */
const clearSpies = (): void => {
  for (const leaf of leaves) {
    leaf.setStyle.mockClear();
    leaf.on.mockClear();
  }
};

/** Spy stub for chroma - returns a stable color array so the classifier
 *  sees the same scale every tick. */
const installChromaStub = (n: number): void => {
  globalThis.chroma = {
    scale: () => ({
      mode: () => ({
        colors: () =>
          Array.from(
            { length: n },
            (_, i) => `#${((i * 40 + 1) * 16).toString(16).padStart(6, "0")}`,
          ),
      }),
    }),
  };
};

afterEach(() => {
  intents = {};
  delete globalThis.chroma;
});

const valueConfig = (nClasses = 6): ValueConfig => ({
  field: "value",
  method: METHOD.EQUAL,
  classes: nClasses,
  scheme: "Reds",
});

/** Time one apply tick for the currently armed intent. Returns the wall
 *  clock for the tick and how many setStyle calls one leaf saw in it. */
const tick = (): { ms: number; perLeaf: number } => {
  clearSpies();
  const t0 = performance.now();
  replayFillState(ui, "overlay1");
  return {
    ms: performance.now() - t0,
    perLeaf: leaves[0].setStyle.mock.calls.length,
  };
};

describe("fillValue.perf @6k", { timeout: 300_000 }, () => {
  it("one setStyle per leaf per tick on both modes - the write is not the difference", () => {
    installChromaStub(6);
    const solidIntent = { fillColor: "#ff0000" };
    const valueIntent = { fillValue: valueConfig() };
    for (let i = 0; i < WARMUP; i++) {
      intents = solidIntent;
      replayFillState(ui, "overlay1");
      intents = valueIntent;
      replayFillState(ui, "overlay1");
    }
    let solidMs = 0;
    let valueMs = 0;
    let solidPerLeaf = 0;
    let valuePerLeaf = 0;
    for (let i = 0; i < TICKS; i++) {
      intents = solidIntent;
      solidMs += tick().ms;
      solidPerLeaf = leaves[0].setStyle.mock.calls.length;
      intents = valueIntent;
      valueMs += tick().ms;
      valuePerLeaf = leaves[0].setStyle.mock.calls.length;
    }
    const solidAvg = solidMs / TICKS;
    const valueAvg = valueMs / TICKS;
    console.log(
      `[fill-value bench] solid mode ${solidAvg.toFixed(3)}ms/tick, value mode ${valueAvg.toFixed(3)}ms/tick x ${N_LEAVES} leaves - value/solid ${(valueAvg / solidAvg).toFixed(2)}x\n[fill-value bench] writes per leaf per tick: solid ${solidPerLeaf}, value ${valuePerLeaf}\n[fill-value bench] value per-leaf ${((valueAvg * 1e3) / N_LEAVES).toFixed(3)} us/leaf (2 walks / tick: collect + apply)`,
    );
    // The invariant: one write per leaf per tick on both modes. A restore
    // followed by a commit would read 2 here, and so would any second pass
    // over the same face.
    expect(solidPerLeaf).toBe(1);
    expect(valuePerLeaf).toBe(1);
    // The whole value premium is the extra collect walk, not an extra write.
    // The ceilings are contention-tolerant: observed 305ms solid and
    // 1.15x value/solid with the full 197-worker suite running alongside,
    // 22ms and 1.15x in isolation.
    expect(valueAvg / solidAvg).toBeLessThan(VALUE_SOLID_RATIO_MAX);
    expect(solidAvg).toBeLessThan(SOLID_AVG_CEILING_MS);
  });

  it("collect-pass alone: reads 6k properties without a setStyle", () => {
    const readProp = (leaf: unknown): number => {
      const props = (leaf as { feature?: { properties?: { value?: number } } }).feature
        ?.properties;
      const v = props?.value;
      return typeof v === "number" && Number.isFinite(v) ? v : -1;
    };
    for (let i = 0; i < WARMUP; i++) {
      walkFillLeaves(layer, readProp);
    }
    let wallMs = 0;
    let collected = 0;
    for (let i = 0; i < TICKS; i++) {
      const t0 = performance.now();
      walkFillLeaves(layer, leaf => {
        if (readProp(leaf) >= 0) collected++;
      });
      wallMs += performance.now() - t0;
    }
    const avgMs = wallMs / TICKS;
    console.log(
      `[fill-value bench] collect-pass alone: ${avgMs.toFixed(3)}ms/tick (${N_LEAVES} property reads, 0 setStyle); collected ${collected} finite values across ${TICKS} ticks`,
    );
    // Contention-tolerant ceiling, same reasoning: 3.3ms in isolation,
    // 48ms with the full suite running alongside.
    expect(avgMs).toBeLessThan(COLLECT_AVG_CEILING_MS);
  });
});
