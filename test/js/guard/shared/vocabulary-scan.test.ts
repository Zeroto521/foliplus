// test/js/guard/shared/vocabulary-scan.test — the scanner kit's contract.
import {
  STRING_MARK,
  codeOnly,
  staleLineAllowlist,
  tokenizeStrings,
} from "./vocabulary-scan.js";
import { describe, expect, it } from "vitest";

describe("codeOnly", () => {
  it("blanks comments but keeps every line and the code around them", () => {
    const src = [
      "const a = 1; // trailing",
      "/* block",
      "   still block */ const b = 2;",
      "const c = 3;",
    ].join("\n");
    const out = codeOnly(src);
    expect(out.split("\n")).toHaveLength(4);
    expect(out).toContain("const a = 1;");
    expect(out).toContain("const b = 2;");
    expect(out).toContain("const c = 3;");
    expect(out).not.toContain("trailing");
    expect(out).not.toContain("block");
  });

  it("does not treat a // inside a string as a comment", () => {
    const out = codeOnly('const url = "https://x"; const y = 1;');
    expect(out).toContain("https://x");
    expect(out).toContain("const y = 1;");
  });
});

describe("tokenizeStrings", () => {
  const classify = (value: string): string =>
    ["alpha", "beta"].includes(value) ? value : "";

  it("marks each string literal as one classified token", () => {
    expect(tokenizeStrings('type T = "alpha" | "beta";', classify)).toBe(
      `type T = ${STRING_MARK}alpha${STRING_MARK} | ${STRING_MARK}beta${STRING_MARK};`,
    );
  });

  it("an unclassified string is an empty token, so union-like data cannot false-positive", () => {
    expect(tokenizeStrings('const s = "gamma" | "delta";', classify)).toBe(
      `const s = ${STRING_MARK}${STRING_MARK} | ${STRING_MARK}${STRING_MARK};`,
    );
  });

  it("blanks a template literal whole and keeps newlines", () => {
    const out = tokenizeStrings("const t = `x y\nz`;\nconst u = 1;", classify);
    expect(out).not.toContain("x y");
    expect(out.split("\n")).toHaveLength(3);
    expect(out).toContain("const u = 1;");
  });

  it("keeps the line structure of a multi-line string", () => {
    const out = tokenizeStrings('const s = "a\nb";\nconst t = 1;', classify);
    expect(out.split("\n")).toHaveLength(3);
  });
});

describe("staleLineAllowlist", () => {
  const sources: Record<string, string> = {
    "a.ts": "line one\n  pinned line  \nline three",
  };
  const read = (file: string): string => {
    const src = sources[file];
    if (src === undefined) throw new Error(`missing ${file}`);
    return src;
  };

  it("keeps an entry that matches a real trimmed line", () => {
    expect(staleLineAllowlist({ "a.ts|pinned line": "why" }, read)).toEqual([]);
  });

  it("reports a line that no longer exists", () => {
    expect(staleLineAllowlist({ "a.ts|retired line": "why" }, read)).toEqual([
      "a.ts|retired line",
    ]);
  });

  it("reports a deleted file instead of throwing", () => {
    expect(staleLineAllowlist({ "gone.ts|anything": "why" }, read)).toEqual([
      "gone.ts|anything",
    ]);
  });

  it("reports a malformed key without a separator", () => {
    expect(staleLineAllowlist({ "no separator": "why" }, read)).toEqual([
      "no separator",
    ]);
  });
});
