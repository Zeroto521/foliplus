// platform/whitespace — the shared host-union whitespace set.
import { describe, expect, it } from "vitest";
import {
  SHARED_WHITESPACE_CODEPOINTS,
  foldSharedWhitespace,
  trimSharedWhitespace,
} from "#platform/whitespace.js";

/** The JavaScript host's own WhiteSpace + LineTerminator set, from the engine. */
const jsHostWhitespace = (): number[] => {
  const found: number[] = [];
  for (let codepoint = 0; codepoint <= 0x10ffff; codepoint++) {
    if (/\s/u.test(String.fromCodePoint(codepoint))) found.push(codepoint);
  }
  return found;
};

/** The code points Python's str.isspace() has and JavaScript's set lacks. */
const PYTHON_ONLY = [0x1c, 0x1d, 0x1e, 0x1f, 0x85];

describe("SHARED_WHITESPACE_CODEPOINTS", () => {
  it("covers both hosts and nothing else", () => {
    const host = new Set(jsHostWhitespace());
    const pythonOnly = new Set(PYTHON_ONLY);
    for (const codepoint of host) {
      expect(SHARED_WHITESPACE_CODEPOINTS).toContain(codepoint);
    }
    for (const codepoint of pythonOnly) {
      expect(SHARED_WHITESPACE_CODEPOINTS).toContain(codepoint);
    }
    for (const codepoint of SHARED_WHITESPACE_CODEPOINTS) {
      expect(
        host.has(codepoint) || pythonOnly.has(codepoint),
        `U+${codepoint.toString(16)} is in neither host set`,
      ).toBe(true);
    }
    // 25 JS host code points + the 5 Python-only ones (U+FEFF is already JS's).
    expect(SHARED_WHITESPACE_CODEPOINTS).toHaveLength(30);
  });

  it("is sorted and unique", () => {
    const sorted = [...SHARED_WHITESPACE_CODEPOINTS].sort((a, b) => a - b);
    expect(SHARED_WHITESPACE_CODEPOINTS).toEqual(sorted);
    expect(new Set(SHARED_WHITESPACE_CODEPOINTS).size).toBe(
      SHARED_WHITESPACE_CODEPOINTS.length,
    );
  });
});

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
