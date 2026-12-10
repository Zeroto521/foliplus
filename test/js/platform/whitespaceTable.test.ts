// platform/whitespaceTable — the generated host-union code point table.
import { describe, expect, it } from "vitest";
import { SHARED_WHITESPACE_CODEPOINTS } from "#platform/whitespaceTable.js";

describe("SHARED_WHITESPACE_CODEPOINTS", () => {
  it("is a sorted, duplicate-free list of real code points", () => {
    expect(SHARED_WHITESPACE_CODEPOINTS.length).toBeGreaterThan(0);
    for (const codepoint of SHARED_WHITESPACE_CODEPOINTS) {
      expect(Number.isInteger(codepoint), String(codepoint)).toBe(true);
      expect(codepoint, String(codepoint)).toBeGreaterThanOrEqual(0);
      expect(codepoint, String(codepoint)).toBeLessThanOrEqual(0x10ffff);
    }
    expect([...SHARED_WHITESPACE_CODEPOINTS].sort((a, b) => a - b)).toEqual(
      SHARED_WHITESPACE_CODEPOINTS,
    );
    expect(new Set(SHARED_WHITESPACE_CODEPOINTS).size).toBe(
      SHARED_WHITESPACE_CODEPOINTS.length,
    );
  });
});
