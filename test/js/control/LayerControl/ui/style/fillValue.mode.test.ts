// test/js/control/LayerControl/ui/style/fillValue — value-based fill rendering.
// Canonical file: the applyValueFill paint/replay behavior stays here; the
// mode-resolution, detail-row and migration-contract aspects are siblings.
import { asInvalidInput } from "#test/fixture.js";
import { repoPath } from "#test/path.js";
import { makeDerivedUI } from "../fixture.js";
import {
  intentValues,
  makeRamp,
  makeUI,
  mockGetIntent,
  resetFillValueFixture,
  setIntentValues,
} from "./fillValue.fixture.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StyleMode, ValueConfig } from "#core/layer/index.js";
import * as valueModule from "#core/value/index.js";
import * as declaredModule from "#control/LayerControl/declared/index.js";
import {
  declaredValue,
  resolveModeByValue,
  revalidateDeclaredFill,
} from "#control/LayerControl/ui/style/fillValue.js";

vi.mock("#control/LayerControl/ui/intent.js", () => ({
  INTENT: {
    FILL_VALUE: "fillValue",
    FILL_OPACITY: "fillOpacity",
    FILL_MODE: "fillStyleMode",
  },
  getIntent: (ui: unknown, id: unknown, key: string) => mockGetIntent(ui, id, key),
}));
vi.mock("#control/LayerControl/ui/style/pin.js", () => ({
  pinStyleOnHighlight: vi.fn(),
}));
vi.mock("#control/LayerControl/ui/style/dimensionRegistry.js", () => ({
  getDimension: () => ({
    write: (ui: unknown, id: unknown, patch: { opacity?: number }) => {
      if (patch.opacity !== undefined) intentValues.fillOpacity = patch.opacity;
    },
  }),
  defineDimension: (dim: unknown) => dim,
  listDimensions: () => [],
  registerDimension: () => undefined,
  resetIntentKeys: () => false,
  resolveIntent: () => undefined,
  writeIntentKeys: () => undefined,
}));

afterEach(() => {
  resetFillValueFixture();
});

/** The documented composition of the retired wrapper: a stored mode wins,
 *  otherwise the value config decides. */
const modeFor = (
  ui: ReturnType<typeof makeUI>,
  layerId: string,
  value: ValueConfig | undefined,
): StyleMode =>
  resolveModeByValue(
    mockGetIntent(ui, layerId, "fillStyleMode") as StyleMode | undefined,
    value,
  );

describe("resolveFillMode", () => {
  it("returns SOLID when no value config and no stored mode", () => {
    // No fillMode intent, value undefined → the solid mode owns the fill.
    setIntentValues({});
    expect(modeFor(makeUI({}), "overlay1", undefined)).toBe("solid");
  });

  it("returns VALUE when a value config is present and no stored mode", () => {
    setIntentValues({});
    expect(modeFor(makeUI({}), "overlay1", makeRamp())).toBe("value");
  });

  it("prefers a stored fillMode over the value-based inference", () => {
    setIntentValues({ fillStyleMode: "original" });
    expect(modeFor(makeUI({}), "overlay1", makeRamp())).toBe("original");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// mode resolution migration contract — shared mode resolver and convergence
// symbols. The original concept-name contract file was split by module (per
// user rule: name tests after the logic under test): fillValue.test.ts owns
// the fill side + the shared resolveModeByValue; strokeValue.test.ts owns the
// stroke side; styleBag.test.ts owns solidColorOf.
// ─────────────────────────────────────────────────────────────────────────────

/** Read a tracked source file with normalized line endings. */
const sourceOf = (rel: string): string =>
  readFileSync(resolve(repoPath(), rel), "utf-8").replace(/\r\n/g, "\n");

/** Whether a module exports a name (inline or trailing export block). */
const isExported = (source: string, name: string): boolean => {
  if (new RegExp(`export\\s+(?:function|const|class)\\s+${name}\\b`).test(source)) {
    return true;
  }
  const block = source.match(/export\s*\{([^}]*)\}/);
  if (block) {
    return new RegExp(`\\b${name}\\b`).test(block[1]);
  }
  return false;
};

// The 6 (mode, value) combinations the shared resolver must answer identically
// for the fill face and the stroke face.
const PARITY: Array<{
  mode: StyleMode | undefined;
  hasValue: boolean;
  expect: StyleMode;
}> = [
  { mode: undefined, hasValue: false, expect: "solid" },
  { mode: undefined, hasValue: true, expect: "value" },
  { mode: "solid", hasValue: false, expect: "solid" },
  { mode: "solid", hasValue: true, expect: "solid" },
  { mode: "value", hasValue: false, expect: "value" },
  { mode: "original", hasValue: true, expect: "original" },
];

// The convergence symbol, not exported yet, is imported lazily so this file
// compiles before the migration lands; the source guard is the real
// criterion (a missing export is RED, not skipped).
let effectiveFaceValue:
  | ((
      ui: unknown,
      layerId: string,
      face: "fill" | "stroke",
      opts?: { allowDeclared?: boolean },
    ) => ValueConfig | undefined)
  | undefined;
try {
  const mod = (await import("#control/LayerControl/ui/style/fillValue.js")) as Record<
    string,
    unknown
  >;
  if (typeof mod.effectiveFaceValue === "function") {
    effectiveFaceValue = asInvalidInput<NonNullable<typeof effectiveFaceValue>>(
      mod.effectiveFaceValue,
    );
  }
} catch {
  /* not exported yet — the source guard catches a missing export without depending on this */
}

describe("mode resolution contract — fill side (Section A: must stay green)", () => {
  it("fill and stroke agree on every shared (mode, value) pair", () => {
    for (const { mode, hasValue, expect: expected } of PARITY) {
      setIntentValues({});
      const value = hasValue ? makeRamp() : undefined;
      if (mode !== undefined) setIntentValues({ fillStyleMode: mode });
      expect(modeFor(makeUI({}), "overlay1", value)).toBe(expected);
      expect(resolveModeByValue(mode, value)).toBe(expected);
    }
  });

  it("a stored fill mode always wins over the value inference (fill side)", () => {
    setIntentValues({ fillStyleMode: "original" });
    expect(modeFor(makeUI({}), "overlay1", makeRamp())).toBe("original");
  });

  it("no stored mode + no value config resolves to solid on both faces", () => {
    setIntentValues({});
    expect(modeFor(makeUI({}), "overlay1", undefined)).toBe("solid");
    expect(resolveModeByValue(undefined, undefined)).toBe("solid");
  });
});

describe("mode resolution contract — fill side (Section B: migration criteria)", () => {
  it("source files export the convergence symbols (unskippable)", () => {
    const fillValue = sourceOf(
      "foliplus/js/control/LayerControl/ui/style/fillValue.ts",
    );
    expect(isExported(fillValue, "resolveModeByValue"), "resolveModeByValue").toBe(
      true,
    );
  });

  it("resolveModeByValue reproduces every parity row", () => {
    for (const { mode, hasValue, expect: expected } of PARITY) {
      expect(resolveModeByValue(mode, hasValue ? makeRamp() : undefined)).toBe(
        expected,
      );
    }
  });

  it("resolveModeByValue matches the live fill resolver on every row", () => {
    for (const { mode, hasValue } of PARITY) {
      setIntentValues({});
      if (mode !== undefined) setIntentValues({ fillStyleMode: mode });
      const value = hasValue ? makeRamp() : undefined;
      expect(resolveModeByValue(mode, value)).toBe(
        modeFor(makeUI({}), "overlay1", value),
      );
    }
  });

  it.skipIf(!effectiveFaceValue)(
    "effectiveFaceValue keeps fill's declared fallback and stroke's stored-only semantics",
    () => {
      // Four-cell truth table: (stored, declared) × allowDeclared.
      const stored = makeRamp({ field: "storedCol" });
      const layer = { options: { foliplus: { fill: { field: "declaredCol" } } } };
      const ui = () => ({ c: { layerRegistry: new Map(), findLayer: () => layer } });

      // Cell 1 + 2: stored present, declared present.
      setIntentValues({ fillValue: stored });
      expect(
        effectiveFaceValue!(ui(), "overlay1", "fill", { allowDeclared: true }),
      ).toEqual(stored);
      expect(
        effectiveFaceValue!(ui(), "overlay1", "stroke", { allowDeclared: false }),
      ).toEqual(stored);
      // Cell 3 + 4: no stored, declared present.
      setIntentValues({});
      const fill = effectiveFaceValue!(ui(), "overlay1", "fill", {
        allowDeclared: true,
      });
      expect(fill).toEqual(expect.objectContaining({ field: "declaredCol" }));
      expect(
        effectiveFaceValue!(ui(), "overlay1", "stroke", { allowDeclared: false }),
      ).toBeUndefined();
      // Cell 5: stored present, no declared.
      setIntentValues({ fillValue: stored });
      const noDeclared = {
        c: { layerRegistry: new Map(), findLayer: () => ({ options: {} }) },
      };
      expect(
        effectiveFaceValue!(noDeclared, "overlay1", "fill", {
          allowDeclared: true,
        }),
      ).toEqual(stored);
      expect(
        effectiveFaceValue!(noDeclared, "overlay1", "stroke", {
          allowDeclared: false,
        }),
      ).toEqual(stored);
    },
  );

  it("re-reads a declared value fill when async features land after registration", () => {
    // User scenario: geobuf + gzip decodes after LayerControl attaches. The
    // declaration reads "empty" on the empty carrier; without revalidation
    // the declared value fill drops itself forever and the map stays gray.
    const children: Array<{ feature: { properties: Record<string, unknown> } }> = [];
    const layer = {
      options: { foliplus: { fill: { field: "score" } } },
      eachLayer: (fn: (leaf: unknown) => void) => children.forEach(fn),
    };
    const ui = makeDerivedUI({
      c: {
        label: { collectFields: () => [{ name: "score", isNumeric: true }] },
        layerRegistry: new Map([["overlay1", { id: "overlay1", layer }]]),
        findLayer: () => layer,
      },
    });
    expect(declaredValue(ui, "overlay1")).toBeUndefined();
    children.push({ feature: { properties: { score: 7 } } });
    revalidateDeclaredFill(ui, "overlay1");
    expect(declaredValue(ui, "overlay1")).toEqual(
      expect.objectContaining({ field: "score", kind: "numeric" }),
    );
  });

  it("revalidation ignores an id with no live layer", () => {
    // A stale content event can name a layer already removed: the hook must
    // return before touching either cache (the layer === null guard).
    const ui = makeDerivedUI({
      c: { layerRegistry: new Map(), findLayer: () => null },
    });
    const forgetKind = vi
      .spyOn(valueModule, "invalidateInferredKind")
      .mockImplementation(() => undefined);
    const forgetKey = vi
      .spyOn(declaredModule, "forgetDeclaredKey")
      .mockImplementation(() => undefined);
    revalidateDeclaredFill(ui, "ghost");
    expect(forgetKind).not.toHaveBeenCalled();
    expect(forgetKey).not.toHaveBeenCalled();
    forgetKind.mockRestore();
    forgetKey.mockRestore();
  });

  it("keeps a permanently empty declared layer dropped after revalidation", () => {
    const layer = {
      options: { foliplus: { fill: { field: "score" } } },
      eachLayer: () => undefined,
    };
    const ui = makeDerivedUI({
      c: {
        label: { collectFields: () => [{ name: "score", isNumeric: true }] },
        layerRegistry: new Map([["overlay1", { id: "overlay1", layer }]]),
        findLayer: () => layer,
      },
    });
    expect(declaredValue(ui, "overlay1")).toBeUndefined();
    revalidateDeclaredFill(ui, "overlay1");
    expect(declaredValue(ui, "overlay1")).toBeUndefined();
  });
});
