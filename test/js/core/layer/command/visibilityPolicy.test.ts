// test/js/core/layer/command/visibilityPolicy - the pure intent/policy rule:
// stored range wins, the map rail clamps, an inverted range covers nothing,
// the author range is the fallback and focus suspends the gate.
import { describe, expect, it } from "vitest";
import { composeVisibilityPolicy, inZoomRange } from "#core/layer/index.js";

const input = (
  overrides: Partial<Parameters<typeof composeVisibilityPolicy>[0]> = {},
): Parameters<typeof composeVisibilityPolicy>[0] => ({
  storedRange: undefined,
  authorRange: undefined,
  mapMin: 0,
  mapMax: 18,
  zoom: 10,
  isFocused: false,
  ...overrides,
});

describe("visibility policy", () => {
  it("is unconstrained with no range", () => {
    expect(inZoomRange(input())).toBe(true);
  });

  it("honours the author range when the user stored none", () => {
    expect(inZoomRange(input({ authorRange: [5, 12] }))).toBe(true);
    expect(inZoomRange(input({ authorRange: [11, 12] }))).toBe(false);
  });

  it("lets the stored range win over the author range", () => {
    expect(inZoomRange(input({ storedRange: [1, 4], authorRange: [5, 12] }))).toBe(
      false,
    );
  });

  it("clamps onto the map rail without rewriting the range", () => {
    expect(
      inZoomRange(input({ storedRange: [5, 10], mapMin: 6, mapMax: 8, zoom: 7 })),
    ).toBe(true);
    expect(
      inZoomRange(input({ storedRange: [5, 10], mapMin: 6, mapMax: 8, zoom: 5 })),
    ).toBe(false);
  });

  it("covers nothing when the rail moved past both endpoints", () => {
    expect(
      inZoomRange(input({ storedRange: [5, 6], mapMin: 7, mapMax: 8, zoom: 7 })),
    ).toBe(false);
  });

  it("suspends the range gate while focused", () => {
    expect(
      composeVisibilityPolicy(input({ isFocused: true, storedRange: [1, 2] })),
    ).toBe(true);
    expect(
      composeVisibilityPolicy(input({ isFocused: false, storedRange: [1, 2] })),
    ).toBe(false);
  });

  it("keeps the composed rule aligned with the zoom helper", () => {
    const storedRange = [4, 9] as const;
    expect(
      composeVisibilityPolicy(input({ storedRange, mapMin: 5, mapMax: 8, zoom: 7 })),
    ).toBe(true);
    expect(
      composeVisibilityPolicy(input({ storedRange, mapMin: 5, mapMax: 8, zoom: 4 })),
    ).toBe(false);
    expect(inZoomRange(input({ storedRange: [8, 5], zoom: 7 }))).toBe(false);
  });
});
