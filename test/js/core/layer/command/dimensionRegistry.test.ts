// test/js/core/layer/command/dimensionRegistry.test.ts - the derived intent ->
// dimension route is the table's projection, never a second hand-written map.
import { asInvalidInput } from "#test/core/fixture.js";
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
    expect(
      dimensionOfIntentKey(
        asInvalidInput<Parameters<typeof dimensionOfIntentKey>[0]>("not-an-intent"),
      ),
    ).toBeUndefined();
  });

  it("advertises exactly the DIM dimensions as capabilities.dimensions", () => {
    // capabilities.dimensions is Object.values(DIM): a missing or ghost dimension
    // would advertise a capability the runtime does not have (or hide one).
    expect(LAYER_API_CAPABILITIES.dimensions).toEqual(Object.values(DIM));
  });

  it("turns RED on a missing dimension and on a ghost dimension", () => {
    const problems = (dims: readonly string[]): string[] => {
      const expected = new Set<string>(Object.values(DIM));
      const actual = new Set(dims);
      return [
        ...[...expected].filter(key => !actual.has(key)).map(key => `missing ${key}`),
        ...[...actual].filter(key => !expected.has(key)).map(key => `ghost ${key}`),
      ];
    };
    const real = [...LAYER_API_CAPABILITIES.dimensions];
    expect(problems(real)).toEqual([]);
    expect(problems(real.filter(key => key !== DIM.OPACITY))).toEqual([
      `missing ${DIM.OPACITY}`,
    ]);
    expect(problems([...real, "phantom"])).toEqual(["ghost phantom"]);
  });
});
