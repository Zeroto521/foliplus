// test/js/guard/kit/vocabulary-scan.test — the scanner kit's contract.
import { walkFiles } from "./source-scan.js";
import {
  STRING_MARK,
  codeOnly,
  staleLineAllowlist,
  tokenizeStrings,
} from "./vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();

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

  it("does not touch the filesystem for a malformed key", () => {
    const readSpy = vi.fn(() => "anything");
    expect(staleLineAllowlist({ "no separator": "why" }, readSpy)).toEqual([
      "no separator",
    ]);
    expect(readSpy).not.toHaveBeenCalled();
  });
});

/** Guards whose scan only needs comments blanked; string content stays
 *  visible on purpose for the guards that match tokens inside strings. */
const SHARED_CODE_ONLY_GUARDS = [
  "test/js/guard/bare-timer.test.ts",
  "test/js/guard/crs-conversion-boundary.test.ts",
  "test/js/guard/crs-type-literal.test.ts",
  "test/js/guard/glyph-prefix-guard.test.ts",
  "test/js/guard/layer-view-facade.test.ts",
  "test/js/guard/layerdoc-single-record.test.ts",
  "test/js/guard/listener-guard.test.ts",
  "test/js/guard/marker-icon-set-icon-guard.test.ts",
  "test/js/guard/placement-provenance.test.ts",
  "test/js/guard/provenance-vocabulary.test.ts",
  "test/js/guard/rail-listener-scope.test.ts",
  "test/js/guard/reveal-consumer.test.ts",
] as const;

/** Guards that must not see string/template contents: a banned token quoted
 *  in a message is not a use, so they import codeOnlyLiterals. */
const SHARED_CODE_ONLY_LITERAL_GUARDS = [
  "test/js/guard/dimension-registry.test.ts",
  "test/js/guard/filter-condition-ownership.test.ts",
  "test/js/guard/panel-row-sequence.test.ts",
  "test/js/guard/revision-funnel.test.ts",
  "test/js/guard/row-frame-commit.test.ts",
  "test/js/guard/row-order-invariance.test.ts",
  "test/js/guard/skip-todo-allowlist.test.ts",
  "test/js/guard/vocabulary.test.ts",
] as const;

/** Guards importing the literals stripper, from source text keyed by repo
 *  path. A guard may import through any relative path (`./kit/`,
 *  `../kit/`, `./` from kit/) and a multi-line import, so the specifier
 *  is resolved against the file's own directory instead of matched as one
 *  literal string. The list above is the reviewed subset; a guard that
 *  migrates without registering is exactly the omission this derives against. */
const literalStripperImporters = (
  sources: Readonly<Record<string, string>>,
): string[] =>
  Object.entries(sources)
    .filter(([rel]) => rel.endsWith(".test.ts"))
    .filter(([rel, src]) =>
      [
        ...src.matchAll(
          /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/gm,
        ),
      ].some(
        ([, names, spec]) =>
          /\bcodeOnlyLiterals\b/.test(names) &&
          resolve(ROOT, dirname(rel), spec) ===
            resolve(ROOT, "test/js/guard/kit/vocabulary-scan.js"),
      ),
    )
    .map(([rel]) => rel)
    .sort();

/** The real guard test tree, keyed by repo path. */
const guardTestSources = (): Record<string, string> =>
  Object.fromEntries(
    [...walkFiles(resolve(ROOT, "test/js/guard"), { extensions: [".ts"] })]
      .map(file => relative(ROOT, file).replace(/\\/g, "/"))
      .filter(rel => rel.endsWith(".test.ts"))
      .map(rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")]),
  );

type Stripper = "codeOnly" | "codeOnlyLiterals";

/** A migrated guard must import its semantic stripper and define no local
 *  copy. The expected primitive is per guard: the two needs are different and
 *  collapsing them into one rule was the #1959 P1. */
const ownerViolations = (
  sources: Readonly<Record<string, string>>,
  expected: Readonly<Record<string, Stripper>>,
): string[] => {
  const out: string[] = [];
  for (const [rel, primitive] of Object.entries(expected)) {
    const src = sources[rel] ?? "";
    const importLine = `import { ${primitive} } from "./kit/vocabulary-scan.js";`;
    if (!src.includes(importLine)) {
      out.push(`${rel}: no shared ${primitive} import`);
    }
    if (src.includes("const codeOnly") || src.includes("function codeOnly")) {
      out.push(`${rel}: local codeOnly copy`);
    }
  }
  return out;
};

const expectedGroups = (): Record<string, Stripper> => ({
  ...Object.fromEntries(
    SHARED_CODE_ONLY_GUARDS.map(rel => [rel, "codeOnly" as Stripper]),
  ),
  ...Object.fromEntries(
    SHARED_CODE_ONLY_LITERAL_GUARDS.map(rel => [rel, "codeOnlyLiterals" as Stripper]),
  ),
});

describe("codeOnly ownership", () => {
  const sources = (): Record<string, string> =>
    Object.fromEntries(
      Object.keys(expectedGroups()).map(rel => [
        rel,
        readFileSync(resolve(ROOT, rel), "utf8"),
      ]),
    );

  it("keeps each guard on the stripper its scan semantics needs", () => {
    expect(ownerViolations(sources(), expectedGroups())).toEqual([]);
  });

  it("registers every guard that imports the literals stripper", () => {
    // A migration that forgets the registry leaves the guard unchecked: the
    // owned list must equal what the tree actually imports, not a subset.
    const actual = literalStripperImporters(guardTestSources());
    expect(actual.length).toBeGreaterThanOrEqual(5);
    expect(actual).toEqual([...SHARED_CODE_ONLY_LITERAL_GUARDS].sort());
  });

  it("derives importers through multi-line and any relative path", () => {
    const sources = {
      "test/js/guard/multi-line.test.ts": [
        "import {",
        "  codeOnly,",
        "  codeOnlyLiterals,",
        '} from "./kit/vocabulary-scan.js";',
      ].join("\n"),
      "test/js/guard/nested/deep.test.ts":
        'import { codeOnlyLiterals } from "../kit/vocabulary-scan.js";',
      "test/js/guard/kit/local.test.ts":
        'import { codeOnlyLiterals } from "./vocabulary-scan.js";',
      "test/js/guard/comment-only.test.ts":
        'import { codeOnly } from "./kit/vocabulary-scan.js";',
      "test/js/guard/fixture.test.ts":
        "const text = 'import { codeOnlyLiterals } from \"./kit/vocabulary-scan.js\";';",
    };
    expect(literalStripperImporters(sources)).toEqual([
      "test/js/guard/kit/local.test.ts",
      "test/js/guard/multi-line.test.ts",
      "test/js/guard/nested/deep.test.ts",
    ]);
  });

  it("turns RED on a re-added copy, a dropped import and a wrong primitive", () => {
    const expected = expectedGroups();
    const literal = SHARED_CODE_ONLY_LITERAL_GUARDS[0];
    const src = sources();
    const withLocalCopy = [src[literal], "const codeOnly = (s: string) => s;"].join(
      "\n",
    );
    expect(ownerViolations({ ...src, [literal]: withLocalCopy }, expected)).toEqual([
      `${literal}: local codeOnly copy`,
    ]);
    const noImport = src[literal].replace(
      'import { codeOnlyLiterals } from "./kit/vocabulary-scan.js";',
      "",
    );
    expect(ownerViolations({ ...src, [literal]: noImport }, expected)).toEqual([
      `${literal}: no shared codeOnlyLiterals import`,
    ]);
    // Judged against the comment-only primitive the literals guard is a
    // violation: the grouping is what keeps the two needs from collapsing.
    expect(ownerViolations(src, { ...expected, [literal]: "codeOnly" })).toEqual([
      `${literal}: no shared codeOnly import`,
    ]);
  });

  it("turns RED on a re-added copy in every registered literals guard", () => {
    const expected = expectedGroups();
    const src = sources();
    for (const literal of SHARED_CODE_ONLY_LITERAL_GUARDS) {
      const withLocalCopy = [src[literal], "const codeOnly = (s: string) => s;"].join(
        "\n",
      );
      expect(ownerViolations({ ...src, [literal]: withLocalCopy }, expected)).toEqual([
        `${literal}: local codeOnly copy`,
      ]);
    }
  });
});
