// test/js/core/layer/command/dimensionRegistry.test.ts - the derived intent ->
// dimension route is the table's projection, never a second hand-written map.
import { describe, expect, it } from "vitest";
import {
  DIM,
  DIMENSION_REGISTRY,
  INTENT,
  LAYER_API_CAPABILITIES,
  dimensionOfIntentKey,
} from "#core/layer/index.js";

describe("dimension registry projections", () => {
  it("routes every declared intent key to its owning dimension", () => {
    for (const dimension of DIMENSION_REGISTRY) {
      for (const spec of dimension.intent) {
        expect(dimensionOfIntentKey(spec.key), spec.key).toBe(dimension.key);
      }
    }
  });

  it("has one owner per intent key", () => {
    const keys = DIMENSION_REGISTRY.flatMap(dimension =>
      dimension.intent.map(spec => spec.key),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(dimensionOfIntentKey(INTENT.BORDER_WEIGHT)).toBe("border");
  });

  it("answers undefined for a key no dimension owns", () => {
    expect(dimensionOfIntentKey("not-an-intent" as never)).toBeUndefined();
  });
});

describe("LayerAPI capability dims", () => {
  /** Bidirectional key-set diff: every DIM is advertised and nothing else is. */
  const dimKeyProblems = (
    dims: readonly string[],
    capabilityKeys: readonly string[],
  ): string[] => {
    const problems: string[] = [];
    for (const key of dims) {
      if (!capabilityKeys.includes(key))
        problems.push(`missing capability dim: ${key}`);
    }
    for (const key of capabilityKeys) {
      if (!dims.includes(key)) problems.push(`ghost capability dim: ${key}`);
    }
    return problems;
  };

  it("advertises exactly the DIM keys", () => {
    expect(
      dimKeyProblems(Object.values(DIM), [...LAYER_API_CAPABILITIES.dims]),
    ).toEqual([]);
  });

  it("turns RED on a missing capability dim", () => {
    const [first, ...rest] = Object.values(DIM);
    expect(dimKeyProblems(Object.values(DIM), rest)).toContain(
      `missing capability dim: ${first}`,
    );
  });

  it("turns RED on a ghost capability dim", () => {
    expect(
      dimKeyProblems(Object.values(DIM), [...LAYER_API_CAPABILITIES.dims, "ghost"]),
    ).toContain("ghost capability dim: ghost");
  });
});
