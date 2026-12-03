import { describe, expect, it } from "vitest";
import { clamp } from "#ui/placementMath.js";

describe("clamp", () => {
  it("returns the value when inside the range", () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
  it("floors at min", () => {
    expect(clamp(-3, 0, 10)).toBe(0);
  });
  it("caps at max", () => {
    expect(clamp(12, 0, 10)).toBe(10);
  });
  it("returns min when the range is degenerate (min > max)", () => {
    expect(clamp(5, 10, 0)).toBe(10);
  });
});
