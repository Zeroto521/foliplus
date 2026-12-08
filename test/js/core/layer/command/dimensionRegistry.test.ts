// test/js/core/layer/command/dimensionRegistry.test.ts - the derived intent ->
// dimension route is the table's projection, never a second hand-written map.
import { describe, expect, it } from "vitest";
import { DIMENSION_REGISTRY, INTENT, dimensionOfIntentKey } from "#core/layer/index.js";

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
