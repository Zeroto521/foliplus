// test/js/script/build/emit-whitespace — the whitespace table generator.
//
// The generated table is only as good as the renderer: a wrong wrap, a dropped
// header or a parser that accepts a malformed table would let a stale or
// hand-edited module pass the byte-equality guard. These cases pin both halves.
import { describe, expect, it } from "vitest";
import {
  parseCodepoints,
  renderWhitespaceTable,
} from "#script/build/emit-whitespace.mjs";

describe("parseCodepoints", () => {
  it("accepts one canonical table", () => {
    expect(parseCodepoints("[9, 10, 32]")).toEqual([9, 10, 32]);
  });

  it("refuses a malformed table instead of comparing an empty set", () => {
    expect(() => parseCodepoints("{}")).toThrow(/JSON array/);
    expect(() => parseCodepoints("[]")).toThrow(/empty/);
    expect(() => parseCodepoints("[32, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[9, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[true]")).toThrow(/code point/);
    expect(() => parseCodepoints("[1114112]")).toThrow(/code point/);
    expect(() => parseCodepoints('["9"]')).toThrow(/code point/);
  });
});

describe("renderWhitespaceTable", () => {
  it("renders the generated header, the array and one export", () => {
    const text = renderWhitespaceTable([9, 10, 32]);
    expect(text).toContain("GENERATED from foliplus/_whitespace.json; do not edit.");
    expect(text).toContain("const SHARED_WHITESPACE_CODEPOINTS: readonly number[] = [");
    expect(text).toContain("  0x9, 0xa, 0x20,");
    expect(text).toContain("export { SHARED_WHITESPACE_CODEPOINTS };");
  });

  it("wraps the array at the print width", () => {
    const text = renderWhitespaceTable(
      Array.from({ length: 40 }, (_, index) => index + 9),
    );
    const rows = text.split("\n").filter(line => line.trimStart().startsWith("0x"));
    expect(rows.length).toBeGreaterThan(1);
    expect(Math.max(...rows.map(row => row.length))).toBeLessThanOrEqual(88);
  });

  it("is deterministic", () => {
    expect(renderWhitespaceTable([9, 32, 0xfeff])).toBe(
      renderWhitespaceTable([9, 32, 0xfeff]),
    );
  });
});
