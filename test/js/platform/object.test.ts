import { describe, expect, it } from "vitest";
import { asObject } from "#platform/object.js";

describe("asObject", () => {
  it("returns the record itself for a plain object", () => {
    const record = { a: 1 };
    expect(asObject(record)).toBe(record);
    expect(asObject({})).toEqual({});
  });

  it("rejects null, undefined and primitives", () => {
    for (const value of [null, undefined, 0, 1, "", "x", true, Symbol("s")]) {
      expect(asObject(value)).toBeNull();
    }
  });

  it("rejects arrays even though typeof says object", () => {
    expect(asObject([])).toBeNull();
    expect(asObject([1, 2])).toBeNull();
  });

  it("passes other objects through unchanged", () => {
    // The historical contract is "object, not array" - not "plain object":
    // Map / Date / class instances are returned as their record view.
    const map = new Map([["a", 1]]);
    const date = new Date(0);
    expect(asObject(map)).toBe(map);
    expect(asObject(date)).toBe(date);
  });
});
