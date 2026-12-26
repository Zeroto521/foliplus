// Unit tests for the shared by-value style mode — valuePaint.
//
// The mode is face-independent: it paints whatever face a \`ValueFaceDecl\`
// declares, and its body carries no FILL/STROKE literal. These tests drive it
// with a STROKE-flavoured demo declaration (a different face, color slot,
// leaf walker and opacity slot than the fill face) and assert the mode writes
// exactly that face — if the mode had a fill branch it would paint
// \`fillColor\`/\`fill\` instead of the demo's \`color\`/\`stroke\`.
//
// The reverse assertion reads the mode's source and requires no FACE / DIM
// vocabulary reference and no fill/stroke style-key literal, so a future
// edit that hardcodes a face cannot pass.
import { installChroma } from "./chroma.fixture.js";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ValueConfig } from "#core/layer/index.js";
import { DEFAULT_SCHEMES, METHOD } from "#core/value/index.js";
import { pinStyleOnHighlight } from "#control/LayerControl/ui/style/pin.js";
import { FACE, walkStyleLeaves } from "#control/LayerControl/ui/style/styleBag.js";
import {
  type ValueFaceDecl,
  forgetDegradedHint,
  paintByValue,
} from "#control/LayerControl/ui/style/valuePaint.js";

vi.mock("#control/LayerControl/ui/style/pin.js", () => ({
  pinStyleOnHighlight: vi.fn(),
}));

/** The pin getter registered for the n-th leaf (0-based). */
const pinGetterOf = (n = 0): (() => Record<string, unknown> | null) =>
  (pinStyleOnHighlight as ReturnType<typeof vi.fn>).mock.calls[n][2];

afterEach(() => {
  delete globalThis.chroma;
  delete globalThis.ss;
  vi.clearAllMocks();
});

const makeFeatureLayer = (features: Array<{ properties: Record<string, unknown> }>) => {
  const leaves = features.map(f => ({
    feature: { properties: f.properties, geometry: { type: "Polygon" } },
    options: {
      color: "#000000",
      weight: 1,
      stroke: true,
      fillColor: "#3388ff",
      fillOpacity: 0.2,
      fill: true,
    },
    getLatLngs: () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ],
    setStyle: vi.fn(),
    on: vi.fn(),
  }));
  return {
    eachLayer: (fn: (layer: unknown) => void) => leaves.forEach(l => fn(l)),
    leaves,
  };
};

const makeUI = (layer: unknown) =>
  ({
    c: {
      layerRegistry: new Map([["demo1", { id: "demo1", layer }]]),
      findLayer: () => layer,
      map: {
        foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
      },
    },
    T: (key: string) => key,
    config: { name: "LayerControl" },
  }) satisfies {
    c: {
      layerRegistry: Map<string, { id: string; layer: unknown }>;
      findLayer: () => unknown;
      map: { foliplus: { hint: { set: unknown; clear: unknown; registerIcon: unknown } } };
    };
    T: (key: string) => string;
    config: { name: string };
  };

const makeRamp = (overrides: Partial<ValueConfig> = {}): ValueConfig => ({
  field: "value",
  method: METHOD.EQUAL,
  classes: 3,
  scheme: DEFAULT_SCHEMES[0],
  ...overrides,
});

// A stroke-flavoured demo face: a different color slot, opacity slot, face
// and leaf walker than the fill face. If valuePaint had a fill branch, this
// declaration would still paint fillColor/fill and the tests below would
// fail — passing proves the mode consumes the declaration's slots.
const demoDecl: ValueFaceDecl = {
  dim: "demoDim",
  face: FACE.STROKE,
  colorKey: "color",
  flatScalar: { key: "opacity", read: () => 0.5 },
  walkLeaves: walkStyleLeaves,
  isValueActive: () => true,
  readValueConfig: () => makeRamp(),
  logLabel: "value-based demo:",
};

describe("paintByValue", () => {
  it("a successful paint reads no CONFIG.name, an error path reads it", () => {
    const reads: string[] = [];
    const saved = window.CONFIG;
    window.CONFIG = {
      ...saved,
      get name() {
        reads.push("name");
        return "SentinelControl";
      },
    };
    try {
      installChroma(["#ff0000", "#00ff00", "#0000ff"]);
      const layer = makeFeatureLayer([{ properties: { value: 1 } }]);
      paintByValue(makeUI(layer), "demo1", makeRamp(), demoDecl);
      expect(reads).toEqual([]);

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        paintByValue(
          makeUI(makeFeatureLayer([{ properties: { value: 1 } }])),
          "demo1",
          makeRamp({ method: "bogus" as never }),
          demoDecl,
        );
        expect(reads.length).toBeGreaterThan(0);
        expect(warn.mock.calls[0][0]).toBe("[SentinelControl] value-based demo:");
      } finally {
        warn.mockRestore();
      }
    } finally {
      window.CONFIG = saved;
    }
  });

  it("paints the declared face, not a hardcoded fill face", () => {
    installChroma(["#ff0000", "#00ff00", "#0000ff"]);
    const layer = makeFeatureLayer([
      { properties: { value: 1 } },
      { properties: { value: 9 } },
    ]);

    paintByValue(makeUI(layer), "demo1", makeRamp(), demoDecl);

    for (const leaf of layer.leaves) {
      const call = vi.mocked(leaf.setStyle).mock.calls[0][0];
      // The declared face's own slot and visibility bit, not fill's.
      expect(call.color).toBeDefined();
      expect(call.stroke).toBe(true);
      expect(call.fillColor).toBeUndefined();
      expect(call.fill).toBeUndefined();
      // The declared opacity slot rides along, not fillOpacity.
      expect(call.opacity).toBe(0.5);
      expect(call.fillOpacity).toBeUndefined();
    }
  });

  it("registers the pin on the declared dimension and replays the declared face", () => {
    installChroma(["#ff0000", "#00ff00", "#0000ff"]);
    const ramp = makeRamp();
    const layer = makeFeatureLayer([{ properties: { value: 5 } }]);

    paintByValue(makeUI(layer), "demo1", ramp, demoDecl);

    expect(pinStyleOnHighlight).toHaveBeenCalledTimes(1);
    expect((pinStyleOnHighlight as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(
      "demoDim",
    );
    const out = pinGetterOf(0)();
    expect(out).not.toBeNull();
    expect(out!.color).toBeDefined();
    expect(out!.stroke).toBe(true);
  });
});

it("paints category leaves via buildCategoryRamp, not the numeric ramp", () => {
  // A category config drives the mode down the buildCategoryRamp mode; the
  // leaf's label must end up in the write's declared color slot.
  installChroma(["#aa0000", "#00aa00", "#0000aa"]);
  const catRamp: ValueConfig = {
    field: "cat",
    kind: "category",
    scheme: DEFAULT_SCHEMES[0],
  } as ValueConfig;
  const catDecl: ValueFaceDecl = {
    ...demoDecl,
    readValueConfig: () => catRamp,
  };
  const layer = makeFeatureLayer([
    { properties: { cat: "alpha" } },
    { properties: { cat: "beta" } },
    { properties: { cat: "alpha" } }, // duplicate label — first-seen wins
  ]);
  paintByValue(makeUI(layer), "demo1", catRamp, catDecl);
  // Both distinct labels got painted (the walk visited them)
  const painted = layer.leaves.map(l => vi.mocked(l.setStyle).mock.calls[0]?.[0]);
  expect(painted[0].color).toBeDefined();
  expect(painted[1].color).toBeDefined();
});

it("warns and skips the write when chroma throws on the scheme", () => {
  // chroma.scale() throws — the mode must log.warn and return without
  // calling setStyle or pinning, not propagate the error.
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  globalThis.chroma = {
    scale: () => {
      throw new Error("unknown scheme");
    },
  } as never;
  const layer = makeFeatureLayer([{ properties: { value: 1 } }]);
  paintByValue(makeUI(layer), "demo1", makeRamp(), demoDecl);
  expect(warnSpy).toHaveBeenCalled();
  // The mode skipped the paint (color key absent from the write) and ran
  // the restore path — the leaf's author color is what setStyle received.
  for (const leaf of layer.leaves) {
    const call = vi.mocked(leaf.setStyle).mock.calls[0]?.[0];
    expect(call?.color).toBe("#000000"); // the author's original, not a ramp color
  }
  warnSpy.mockRestore();
});

it("degrades to equal and reports when the classifier dependency is missing", () => {
  // A jenks/quantile method reads the simple-statistics CDN global. A page
  // that never loaded it has no classifier source, so the mode must degrade
  // to the equal method and tell the user instead of silently leaving the
  // layer uncolored. Removing the fallback makes this test red: the leaf
  // would keep the author's color and no hint would be shown.
  installChroma(["#ff0000", "#00ff00", "#0000ff"]);
  delete globalThis.ss;
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const layer = makeFeatureLayer([
    { properties: { value: 1 } },
    { properties: { value: 9 } },
  ]);
  const ui = makeUI(layer);

  paintByValue(ui, "demo1", makeRamp({ method: METHOD.JENKS }), demoDecl);

  // The ramp was rebuilt with equal — a real ramp color, not the author's.
  for (const leaf of layer.leaves) {
    const call = vi.mocked(leaf.setStyle).mock.calls[0]?.[0];
    expect(call?.color).toBeDefined();
    expect(call?.color).not.toBe("#000000");
  }
  // The degradation was reported: a warn and a user-visible hint.
  expect(warnSpy).toHaveBeenCalled();
  const showHint = (ui.c.map.foliplus as { hint: { set: unknown } }).hint.set;
  expect(showHint).toHaveBeenCalledTimes(1);
  expect(showHint.mock.calls[0][0]).toBe("LayerControl");
  expect(showHint.mock.calls[0][2]).toBe("style_value_classify_degraded");
  warnSpy.mockRestore();
});

it("reports the classify degradation at most once per layer per page", () => {
  // Two consecutive degrades of the SAME layer must pop the hint once, not
  // once per re-render. Removing the per-layer dedup makes this red: the
  // second paintByValue re-pops the hint (showHint called twice).
  installChroma(["#ff0000", "#00ff00", "#0000ff"]);
  delete globalThis.ss;
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const layer = makeFeatureLayer([
    { properties: { value: 1 } },
    { properties: { value: 9 } },
  ]);
  const ui = makeUI(layer);

  paintByValue(ui, "demo1", makeRamp({ method: METHOD.JENKS }), demoDecl);
  paintByValue(ui, "demo1", makeRamp({ method: METHOD.JENKS }), demoDecl);

  // The hint was deduped: the second apply reused the cached decision and
  // did not re-pop the degradation message.
  const showHint = (ui.c.map.foliplus as { hint: { set: unknown } }).hint.set;
  expect(showHint).toHaveBeenCalledTimes(1);
  expect(showHint.mock.calls[0][2]).toBe("style_value_classify_degraded");
  warnSpy.mockRestore();
});

it("re-arms the hint for a layer id that a removed layer wore", () => {
  // The dedup Set is keyed by the map, but the ids inside it are not
  // bounded by anything: a layer removed mid-session keeps its id for the
  // life of the page. That is worse than the retained bytes — a page that
  // reuses the id for a fresh layer would read as "already hinted" and the
  // new layer would degrade silently, even though the dependency has since
  // loaded. The teardown drop clears the id; deleting forgetDegradedHint
  // makes this red (the second paint reuses the cached decision and the
  // hint stays at one).
  installChroma(["#ff0000", "#00ff00", "#0000ff"]);
  delete globalThis.ss;
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const layer = makeFeatureLayer([
    { properties: { value: 1 } },
    { properties: { value: 9 } },
  ]);
  const ui = makeUI(layer);
  const showHint = (ui.c.map.foliplus as { hint: { set: unknown } }).hint.set;

  paintByValue(ui, "demo1", makeRamp({ method: METHOD.JENKS }), demoDecl);
  expect(showHint).toHaveBeenCalledTimes(1);

  // The layer leaves the page: the teardown drops its decision.
  forgetDegradedHint(ui.c.map, "demo1");

  // A layer reusing the id starts un-hinted: the degradation is reported
  // again instead of staying silent.
  paintByValue(ui, "demo1", makeRamp({ method: METHOD.JENKS }), demoDecl);

  expect(showHint).toHaveBeenCalledTimes(2);
  expect(showHint.mock.calls[1][2]).toBe("style_value_classify_degraded");
  warnSpy.mockRestore();
});

it("restores the author's face when the ramp classifies no leaf", () => {
  // installChroma returning empty → both scale and catScale are null →
  // the mode takes the restore (commitStyleDimMerged) branch, not paint.
  globalThis.chroma = {
    scale: () => ({ mode: () => ({ colors: () => [] }), colors: () => [] }),
  } as never;
  const layer = makeFeatureLayer([
    { properties: { value: 1 } },
    { properties: { value: 99 } },
  ]);
  paintByValue(makeUI(layer), "demo1", makeRamp(), demoDecl);
  // The restore path ran — the author's color (unchanged) is what setStyle
  // received, not a ramp color. The mode skipped the paint.
  for (const leaf of layer.leaves) {
    const call = vi.mocked(leaf.setStyle).mock.calls[0]?.[0];
    expect(call?.color).toBe("#000000"); // author's original preserved
  }
});

it("replays the category color on mouseout via the pin getter", () => {
  installChroma(["#aa0000", "#00aa00"]);
  const catRamp: ValueConfig = {
    field: "cat",
    kind: "category",
    scheme: DEFAULT_SCHEMES[0],
  } as ValueConfig;
  const catDecl: ValueFaceDecl = {
    ...demoDecl,
    readValueConfig: () => catRamp,
  };
  const layer = makeFeatureLayer([{ properties: { cat: "alpha" } }]);
  paintByValue(makeUI(layer), "demo1", catRamp, catDecl);
  const out = pinGetterOf(0)();
  expect(out).not.toBeNull();
  expect(out!.color).toBeDefined();
});

describe("a face without a user flatScalar", () => {
  // The flatScalar mode must be optional per face: a dimension with no user flatScalar
  // (e.g. a stroke that has no width-as-flatScalar slot) passes null and the paint
  // writes/replays only the color. A no-flatScalar face is the only way to reach
  // the paint's flatScalar-skipping branches.
  const noflatScalarDecl: ValueFaceDecl = {
    dim: "demoDim",
    face: FACE.STROKE,
    colorKey: "color",
    flatScalar: null,
    walkLeaves: walkStyleLeaves,
    isValueActive: () => true,
    readValueConfig: () => makeRamp(),
    logLabel: "value-based demo:",
  };

  it("writes the ramp color without a flatScalar slot", () => {
    installChroma(["#ff0000", "#00ff00", "#0000ff"]);
    const layer = makeFeatureLayer([
      { properties: { value: 1 } },
      { properties: { value: 9 } },
    ]);

    paintByValue(makeUI(layer), "demo1", makeRamp(), noflatScalarDecl);

    for (const leaf of layer.leaves) {
      const call = vi.mocked(leaf.setStyle).mock.calls[0][0];
      expect(call.color).toBeDefined();
      expect(call.opacity).toBeUndefined();
      expect(call.stroke).toBe(true);
    }
  });

  it("replays the declared color without a flatScalar slot for an in-domain numeric leaf", () => {
    installChroma(["#ff0000", "#00ff00", "#0000ff"]);
    const layer = makeFeatureLayer([{ properties: { value: 5 } }]);

    paintByValue(makeUI(layer), "demo1", makeRamp(), noflatScalarDecl);

    const out = pinGetterOf(0)();
    expect(out).not.toBeNull();
    expect(out!.color).toBeDefined();
    expect(out!.opacity).toBeUndefined();
  });

  it("returns null for an out-of-reach leaf when the face has no flatScalar", () => {
    installChroma(["#ff0000", "#00ff00", "#0000ff"]);
    const features = [{ properties: { value: 5 } }];
    const layer = makeFeatureLayer(features);
    paintByValue(makeUI(layer), "demo1", makeRamp(), noflatScalarDecl);

    // The live value turns non-finite after the cache was built: the pin has
    // nothing to replay and, with no user flatScalar, nothing to add on top.
    features[0].properties.value = NaN;
    expect(pinGetterOf(0)()).toBeNull();
  });

  it("replays a categorical color without a flatScalar slot", () => {
    installChroma(["#e41a1c", "#377eb8"]);
    const layer = makeFeatureLayer([{ properties: { kind: "forest" } }]);
    const ramp = makeRamp({ kind: "category", field: "kind" });
    const catDecl: ValueFaceDecl = {
      ...noflatScalarDecl,
      readValueConfig: () => ramp,
    };

    paintByValue(makeUI(layer), "demo1", ramp, catDecl);

    const out = pinGetterOf(0)();
    expect(out).not.toBeNull();
    expect(out!.color).toBeDefined();
    expect(out!.opacity).toBeUndefined();
  });
});

describe("valuePaint carries no face literal", () => {
  it("never references the FACE / DIM vocabularies or a fill/stroke style key", () => {
    const source = readFileSync(
      `${process.cwd()}/foliplus/js/control/LayerControl/ui/style/valuePaint.ts`,
      "utf8",
    );
    // Strip comments so prose ("fill carriers", "stroke face") cannot mask a
    // real branch — the assertion targets code only.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/\bFACE\./);
    expect(code).not.toMatch(/\bDIM\./);
    expect(code).not.toMatch(/["'](fillColor|fillOpacity|fill|stroke)["']/);
  });
});
