// test/js/guard/shared/vocabulary-scan.test — the scanner kit's contract.
import {
  STRING_MARK,
  codeOnly,
  staleLineAllowlist,
  tokenizeStrings,
} from "./vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Guards migrated off a private comment stripper. Each must keep importing the
 *  shared owner and keep no local copy. resolve-once is deliberately absent: it
 *  is migrated by the in-flight #1949, not by this batch. */
const SHARED_CODE_ONLY_GUARDS = [
  "test/js/guard/author-name-single-write.test.ts",
  "test/js/guard/bare-timer.test.ts",
  "test/js/guard/crs-conversion-boundary.test.ts",
  "test/js/guard/crs-type-literal.test.ts",
  "test/js/guard/glyph-prefix-guard.test.ts",
  "test/js/guard/layer-view-facade.test.ts",
  "test/js/guard/layerdoc-single-record.test.ts",
  "test/js/guard/listener-guard.test.ts",
  "test/js/guard/marker-icon-set-icon-guard.test.ts",
  "test/js/guard/panel-row-sequence.test.ts",
  "test/js/guard/placement-provenance.test.ts",
  "test/js/guard/provenance-vocabulary.test.ts",
  "test/js/guard/rail-listener-scope.test.ts",
  "test/js/guard/reveal-consumer.test.ts",
  "test/js/guard/row-frame-commit.test.ts",
  "test/js/guard/row-order-invariance.test.ts",
] as const;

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

/** A migrated guard must import the shared codeOnly and define none of its own. */
const ownerViolations = (
  sources: Readonly<Record<string, string>>,
  guards: readonly string[],
): string[] => {
  const out: string[] = [];
  for (const rel of guards) {
    const src = sources[rel] ?? "";
    if (
      !/import \{[^}]*\bcodeOnly\b[^}]*\} from "\.\/shared\/vocabulary-scan\.js"/.test(
        src,
      )
    ) {
      out.push(`${rel}: no shared codeOnly import`);
    }
    if (/(?:const|function)\s+codeOnly\b/.test(src)) {
      out.push(`${rel}: local codeOnly`);
    }
  }
  return out;
};

describe("codeOnly ownership", () => {
  it("keeps the migrated guards on the shared stripper", () => {
    const sources = Object.fromEntries(
      SHARED_CODE_ONLY_GUARDS.map(rel => [
        rel,
        readFileSync(resolve(ROOT, rel), "utf8"),
      ]),
    );
    expect(ownerViolations(sources, SHARED_CODE_ONLY_GUARDS)).toEqual([]);
  });

  it("turns RED on a re-added local copy and on a dropped import", () => {
    const rel = SHARED_CODE_ONLY_GUARDS[0];
    const src = readFileSync(resolve(ROOT, rel), "utf8");
    expect(
      ownerViolations({ [rel]: `${src}\nconst codeOnly = (s: string) => s;` }, [rel]),
    ).toEqual([`${rel}: local codeOnly`]);
    const noImport = src.replace(
      /import \{[^}]*codeOnly[^}]*\} from "\.\/shared\/vocabulary-scan\.js";/,
      "",
    );
    expect(ownerViolations({ [rel]: noImport }, [rel])).toEqual([
      `${rel}: no shared codeOnly import`,
    ]);
  });
});
