// test/js/core/leaflet/markerColorPreset — the marker chassis colour mapping.
// markerColorHexOf is the single mapping point for author, declared and
// rendered chassis colours; it must answer null for anything that is not a
// preset name or a CSS hex, including Object.prototype member names.
import { describe, expect, it } from "vitest";
import { markerColorHexOf, presetNameOfHex } from "#core/leaflet/index.js";

describe("markerColorHexOf", () => {
  it("maps a preset name forward to its hex", () => {
    expect(markerColorHexOf("red")).toBe("#d63e2a");
    expect(markerColorHexOf("blue")).toBe("#38aadd");
  });

  it("normalizes a 3- or 6-digit CSS hex", () => {
    expect(markerColorHexOf("#ABC")).toBe("#aabbcc");
    expect(markerColorHexOf("#AABBCC")).toBe("#aabbcc");
  });

  it("answers null for inherited Object.prototype names", () => {
    // The table is a plain object, so constructor/toString/__proto__ resolve to
    // Object.prototype members. The declared return is string | null, and a
    // function flowing into presetNameOfHex would throw on toLowerCase.
    for (const name of ["constructor", "toString", "__proto__", "valueOf"]) {
      const hex = markerColorHexOf(name);
      expect(hex, name).toBeNull();
      expect(typeof hex, name).not.toBe("function");
    }
  });

  it("answers null for an unknown name or a non-string", () => {
    expect(markerColorHexOf("not-a-color")).toBeNull();
    expect(markerColorHexOf("")).toBeNull();
    expect(markerColorHexOf(123)).toBeNull();
    expect(markerColorHexOf(undefined)).toBeNull();
  });
});

describe("presetNameOfHex", () => {
  it("resolves each preset hex back to its name", () => {
    expect(presetNameOfHex("#d63e2a")).toBe("red");
    expect(presetNameOfHex("#38AADD")).toBe("blue");
  });

  it("answers null for a non-preset hex", () => {
    expect(presetNameOfHex("#123456")).toBeNull();
  });
});
