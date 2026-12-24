// test/js/guard/type-import-style.test.ts - pure type imports use one top-level style.
//
// The style contract: a declaration whose named specifiers are ALL type-only is
// `import type { ... }`; a mixed declaration stays one `import { type A, B }`.
// The eslint rule (import-x/consistent-type-specifier-style) enforces the
// preferred shape for new code; this guard owns the AST count, because a
// line-level grep cannot prove the convertible count is zero (a multi-line
// declaration, an alias or a reformat all evade it).
//
// Scope is every non-.d.ts source the build reads (production, tests, scripts,
// config), not only foliplus/js: the style is repo-wide.
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const ROOTS: readonly string[] = ["foliplus/js", "test/js", "script", "config"].map(
  dir => join(REPO, dir),
);
const EXTRA_FILES: readonly string[] = [join(REPO, "eslint.config.js")];
const SKIP = new Set(["node_modules", "dist", ".build", "coverage"]);
const SOURCE_EXTENSIONS = [".ts", ".mjs", ".cjs", ".js"] as const;

/** One reviewed exception: exact file plus why its declaration cannot convert.
 *  Empty today: every convertible declaration was converted in the same PR. */
type Allowance = { readonly file: string; readonly reason: string };
const ALLOWED: readonly Allowance[] = [];

type Hit = { readonly file: string; readonly line: number };

/** Every non-.d.ts source in the scan scope. */
const sourceFiles = (): string[] => {
  const files: string[] = [];
  for (const root of ROOTS) {
    for (const file of walkFiles(root, { skip: SKIP, extensions: SOURCE_EXTENSIONS })) {
      if (!file.endsWith(".d.ts")) files.push(file);
    }
  }
  files.push(...EXTRA_FILES);
  return files;
};

const repoPathOf = (file: string): string => relative(REPO, file).replaceAll("\\", "/");

/** Pure over its input: the convertible declarations in one source. The
 *  criterion is the plan's AST rule - not `isTypeOnly`, every named specifier
 *  is type, and no default import (a default binding may be a value). */
const convertibleHits = (file: string, source: string): Hit[] => {
  const sf = sourceFile(file, source);
  const hits: Hit[] = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly || clause.name) continue;
    const bindings = clause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) {
      continue;
    }
    if (!bindings.elements.every(element => element.isTypeOnly)) continue;
    hits.push({
      file,
      line: sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1,
    });
  }
  return hits;
};

/** All problems for one hit list; empty only when every convertible declaration
 *  is either converted or covered by a live allowance. */
const problemsOf = (
  hits: readonly Hit[],
  allowed: readonly Allowance[] = ALLOWED,
): string[] => {
  const allowedFiles = new Set(allowed.map(entry => entry.file));
  const problems: string[] = [];
  for (const hit of hits) {
    if (allowedFiles.has(hit.file)) continue;
    problems.push(
      `${hit.file}:${hit.line}: all-type named import must be \`import type { ... }\``,
    );
  }
  for (const entry of allowed) {
    if (!hits.some(hit => hit.file === entry.file)) {
      problems.push(
        `${entry.file}: stale allowance - no convertible declaration any more`,
      );
    }
  }
  return problems;
};

describe("type-import style", () => {
  it("scans a non-trivial source tree", () => {
    const files = sourceFiles();
    // Anti-vacuous: the scope spans the whole repo, not one small directory.
    expect(files.length).toBeGreaterThan(1000);
    expect(files.some(file => file.endsWith(".ts"))).toBe(true);
    expect(files.some(file => file.endsWith(".mjs"))).toBe(true);
  });

  it("has no convertible inline type import", { timeout: 60_000 }, () => {
    const hits = sourceFiles().flatMap(file =>
      convertibleHits(repoPathOf(file), readFileSync(file, "utf8")),
    );
    expect(problemsOf(hits)).toEqual([]);
  });

  it("turns RED on a convertible declaration", () => {
    const hits = convertibleHits("probe.ts", 'import { type A, type B } from "x";');
    expect(hits).toEqual([{ file: "probe.ts", line: 1 }]);
    expect(problemsOf(hits)).not.toEqual([]);
  });

  it("leaves mixed and already-top-level imports alone", () => {
    // Mixed keeps one inline declaration; top-level is already the target.
    expect(convertibleHits("probe.ts", 'import { type A, B } from "x";')).toEqual([]);
    expect(convertibleHits("probe.ts", 'import type { A } from "x";')).toEqual([]);
    expect(convertibleHits("probe.ts", 'import { A } from "x";')).toEqual([]);
    expect(convertibleHits("probe.ts", 'import A, { type B } from "x";')).toEqual([]);
  });

  it("silences a hit only through a matching allowance", () => {
    const hits = convertibleHits("probe.ts", 'import { type A } from "x";');
    expect(problemsOf(hits, [{ file: "probe.ts", reason: "injected" }])).toEqual([]);
    expect(
      problemsOf(hits, [{ file: "other.ts", reason: "injected" }]).some(problem =>
        problem.includes("stale allowance"),
      ),
    ).toBe(true);
  });

  it("turns RED on a stale allowance", () => {
    expect(problemsOf([], [{ file: "gone.ts", reason: "injected stale row" }])).toEqual(
      [expect.stringContaining("stale allowance")],
    );
  });
});
