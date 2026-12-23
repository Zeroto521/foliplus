// test/js/platform/protoSafe - the one prototype-safe key vocabulary and own-key dictionary.
import { describe, expect, it } from "vitest";
import { FORBIDDEN_KEYS, isSafeKey, ownDict } from "#platform/protoSafe.js";

describe("protoSafe", () => {
  it("rejects exactly the three prototype-reaching names", () => {
    expect([...FORBIDDEN_KEYS].sort()).toEqual([
      "__proto__",
      "constructor",
      "prototype",
    ]);
    for (const key of FORBIDDEN_KEYS) expect(isSafeKey(key)).toBe(false);
    // Inherited names are NOT rejected here: the own-key dictionary is what
    // makes them unrepresentable, and rejecting them would drop real data.
    for (const key of ["", "toString", "hasOwnProperty", "valueOf", "a.b"]) {
      expect(isSafeKey(key)).toBe(true);
    }
  });

  it("builds a null-prototype dictionary: inherited names are absent", () => {
    const dict = ownDict<number>();
    expect(Object.getPrototypeOf(dict)).toBeNull();
    expect(dict.toString).toBeUndefined();
    expect("constructor" in dict).toBe(false);
    dict.a = 1;
    expect(dict.a).toBe(1);
  });

  it("keeps __proto__ as an ordinary own key", () => {
    const dict = ownDict<unknown>();
    dict["__proto__"] = "value";
    expect(Object.getPrototypeOf(dict)).toBeNull();
    expect(Object.keys(dict)).toEqual(["__proto__"]);
    expect(dict["__proto__"]).toBe("value");
  });

  it("copies own enumerable keys only, shallowly", () => {
    const nested = { deep: true };
    const source = Object.create({ inherited: 1 }) as Record<string, unknown>;
    source.own = nested;
    const dict = ownDict(source);
    expect(Object.getPrototypeOf(dict)).toBeNull();
    expect(dict.own).toBe(nested);
    expect("inherited" in dict).toBe(false);
  });
});
