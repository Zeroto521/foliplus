// platform/whitespace — the shared host-union whitespace helpers.
import { describe, expect, it } from "vitest";
import { foldSharedWhitespace, trimSharedWhitespace } from "#platform/whitespace.js";
import { SHARED_WHITESPACE_CODEPOINTS } from "#platform/whitespaceTable.js";

describe("foldSharedWhitespace", () => {
  it.each(SHARED_WHITESPACE_CODEPOINTS)("folds U+%s", codepoint => {
    const char = String.fromCodePoint(codepoint);
    expect(foldSharedWhitespace(`A${char}B`)).toBe("A B");
    expect(foldSharedWhitespace(char + char)).toBe(" ");
  });

  it("collapses a mixed run to one space", () => {
    expect(foldSharedWhitespace("\uFEFF\u001C\t A \u0085\u3000")).toBe(" A ");
  });

  it("keeps a code point outside the set", () => {
    expect(foldSharedWhitespace("A\u200BB")).toBe("A\u200BB");
  });
});

describe("trimSharedWhitespace", () => {
  it.each(SHARED_WHITESPACE_CODEPOINTS)("trims U+%s", codepoint => {
    const char = String.fromCodePoint(codepoint);
    expect(trimSharedWhitespace(`${char}A${char}`)).toBe("A");
  });

  it("keeps internal runs", () => {
    expect(trimSharedWhitespace(" A  B ")).toBe("A  B");
  });

  it("keeps a code point outside the set", () => {
    expect(trimSharedWhitespace("\u200BA\u200B")).toBe("\u200BA\u200B");
  });
});
