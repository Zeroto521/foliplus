// test/js/core/value/finite — the single finite-number gate the data layer
// shares. One definition, one behaviour table: field inference, ramp
// classification, filter evaluation and snapshot normalisation all narrow
// through this predicate, so its exclusions are the data layer's contract.
import { describe, expect, it } from "vitest";
import { isFiniteNumber } from "#core/value/index.js";

describe("isFiniteNumber", () => {
  it("accepts finite numbers, including negatives and zero", () => {
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(-0)).toBe(true);
    expect(isFiniteNumber(3.14)).toBe(true);
    expect(isFiniteNumber(-1e10)).toBe(true);
  });

  it("rejects the non-finite numbers a sort cannot place", () => {
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteNumber(Number.NEGATIVE_INFINITY)).toBe(false);
  });

  it("rejects numeric strings, null, undefined, booleans and objects", () => {
    expect(isFiniteNumber("10")).toBe(false);
    expect(isFiniteNumber(null)).toBe(false);
    expect(isFiniteNumber(undefined)).toBe(false);
    expect(isFiniteNumber(true)).toBe(false);
    expect(isFiniteNumber({})).toBe(false);
  });

  it("narrows the type so a caller needs no second typeof check", () => {
    const values: unknown[] = [1, "2", Number.NaN, null];
    const finite = values.filter(isFiniteNumber);
    expect(finite).toEqual([1]);
  });
});
