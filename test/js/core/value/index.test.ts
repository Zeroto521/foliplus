import { describe, expect, expectTypeOf, it } from "vitest";
import { isNonBlankString, isNonEmptyString, isString } from "#core/value/index.js";
import * as platformString from "#platform/string.js";

describe("core/value barrel re-exports the platform string gate", () => {
  it("re-exports the exact platform predicates (same function identity)", () => {
    expect(isString).toBe(platformString.isString);
    expect(isNonEmptyString).toBe(platformString.isNonEmptyString);
    expect(isNonBlankString).toBe(platformString.isNonBlankString);
  });

  it("keeps the runtime behavior of the three gates", () => {
    expect(isString("x")).toBe(true);
    expect(isString("")).toBe(true);
    expect(isString(1)).toBe(false);
    expect(isString(null)).toBe(false);
    expect(isNonEmptyString("")).toBe(false);
    expect(isNonEmptyString("x")).toBe(true);
    expect(isNonBlankString("   ")).toBe(false);
    expect(isNonBlankString(" x ")).toBe(true);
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
