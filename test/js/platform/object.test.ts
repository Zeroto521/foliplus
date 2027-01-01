import { describe, expect, it } from "vitest";
import { asObject, isObjectLike } from "#platform/object.js";

describe("isObjectLike", () => {
  it("accepts plain objects, arrays, Date, Map, class instances and null-prototype records", () => {
    class Box {
      contents = 1;
    }
    const bare = Object.create(null) as Record<string, unknown>;
    for (const value of [
      {},
      { a: 1 },
      [],
      [1, 2],
      new Date(0),
      new Map(),
      new Box(),
      bare,
    ]) {
      expect(isObjectLike(value)).toBe(true);
    }
  });

  it("rejects null, undefined, primitives, symbols, bigints and functions", () => {
    for (const value of [
      null,
      undefined,
      0,
      1,
      "",
      "x",
      true,
      Symbol("s"),
      10n,
      () => 1,
    ]) {
      expect(isObjectLike(value)).toBe(false);
    }
  });
});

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

  it("rejects Map and Date as non-plain records", () => {
    // asObject is the plain-object boundary: a Map / Date carries its own
    // prototype, not Object.prototype, so it is not the string-keyed record
    // shape untrusted payloads actually have.
    expect(asObject(new Map([["a", 1]]))).toBeNull();
    expect(asObject(new Date(0))).toBeNull();
  });

  it("rejects class instances but passes null-prototype records", () => {
    class Box {
      contents = 1;
    }
    expect(asObject(new Box())).toBeNull();
    const bare = Object.create(null) as Record<string, unknown>;
    bare.contents = 2;
    expect(asObject(bare)).toBe(bare);
    expect(asObject(() => 1)).toBeNull();
  });
});
