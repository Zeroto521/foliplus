// test/js/platform/string — the one string gate's predicates.
import { describe, expect, expectTypeOf, it } from "vitest";
import { isNonBlankString, isNonEmptyString, isString } from "#platform/string.js";

describe("string gate", () => {
  it("isString accepts only strings", () => {
    expect(isString("x")).toBe(true);
    expect(isString("")).toBe(true);
    expect(isString(0)).toBe(false);
    expect(isString(null)).toBe(false);
    expect(isString(undefined)).toBe(false);
    expect(isString(["x"])).toBe(false);
  });

  it("isNonEmptyString rejects the empty string", () => {
    expect(isNonEmptyString("x")).toBe(true);
    expect(isNonEmptyString(" ")).toBe(true);
    expect(isNonEmptyString("")).toBe(false);
    expect(isNonEmptyString(1)).toBe(false);
  });

  it("isNonBlankString rejects whitespace-only strings", () => {
    expect(isNonBlankString("x")).toBe(true);
    expect(isNonBlankString(" x ")).toBe(true);
    expect(isNonBlankString("   ")).toBe(false);
    expect(isNonBlankString("")).toBe(false);
    expect(isNonBlankString(null)).toBe(false);
  });

  it("narrows unknown to string at the type level", () => {
    const value: unknown = "abc";
    if (isString(value)) {
      expectTypeOf(value).toEqualTypeOf<string>();
      expect(value.toUpperCase()).toBe("ABC");
    }
    const maybe: unknown = "abc";
    if (isNonEmptyString(maybe)) {
      expectTypeOf(maybe).toEqualTypeOf<string>();
    }
    const named: unknown = "abc";
    if (isNonBlankString(named)) {
      expectTypeOf(named).toEqualTypeOf<string>();
    }
  });
});
