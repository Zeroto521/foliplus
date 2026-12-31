// test/js/core/value/string — the three string gates the data layer shares.
// One definition, one behavior table: intent validation, the persisted order
// parser, the filter grammar and the filter runtime all narrow through these
// predicates, so their exclusions are the data layer's contract.
import { describe, expect, it } from "vitest";
import { isNonBlankString, isNonEmptyString, isString } from "#core/value/index.js";

describe("isString", () => {
  it("accepts any string, including the empty one", () => {
    expect(isString("")).toBe(true);
    expect(isString("abc")).toBe(true);
    expect(isString("  ")).toBe(true);
  });

  it("rejects every non-string value", () => {
    expect(isString(0)).toBe(false);
    expect(isString(null)).toBe(false);
    expect(isString(undefined)).toBe(false);
    expect(isString(true)).toBe(false);
    expect(isString({})).toBe(false);
    expect(isString(["a"])).toBe(false);
  });
});

describe("isNonEmptyString", () => {
  it("accepts a string with at least one character", () => {
    expect(isNonEmptyString("a")).toBe(true);
    expect(isNonEmptyString("  ")).toBe(true);
  });

  it("rejects the empty string and every non-string value", () => {
    expect(isNonEmptyString("")).toBe(false);
    expect(isNonEmptyString(null)).toBe(false);
    expect(isNonEmptyString(undefined)).toBe(false);
    expect(isNonEmptyString(0)).toBe(false);
  });
});

describe("isNonBlankString", () => {
  it("accepts a string carrying a printable character", () => {
    expect(isNonBlankString("a")).toBe(true);
    expect(isNonBlankString(" a ")).toBe(true);
  });

  it("rejects empty, whitespace-only and non-string values", () => {
    expect(isNonBlankString("")).toBe(false);
    expect(isNonBlankString("   ")).toBe(false);
    expect(isNonBlankString("\t\n")).toBe(false);
    expect(isNonBlankString(null)).toBe(false);
    expect(isNonBlankString(false)).toBe(false);
  });
});

it("narrows the type so a caller needs no second typeof check", () => {
  const values: unknown[] = ["x", 1, "", null];
  const strings = values.filter(isString);
  expect(strings).toEqual(["x", ""]);
});
