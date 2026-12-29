import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Drift guard: no source or test file may reach the repo root (or any path
// outside its own subtree) with a parent-dir chain of two or more `../`
// segments in an import/export/require/dynamic-import specifier. Deep chains
// were the failure mode — each `resolve(__dirname, upN)` encoded the file's
// own nesting depth, so moving one file silently broke the anchor. The shared
// helper test/js/path.ts (imported via the #test alias) is the single source
// for repo-relative paths, and the #test/#core/#control/… aliases are the
// single source for where a shared module lives — so a specifier walking up
// two or more levels has no business being a relative path.
//
// This guard scans the tracked source/test/script/config tree and fails on any
// match, so a future author reintroducing a deep parent-dir chain is caught at
// authoring time (CI), not in review. The scan parses each file with the
// shared AST kit (not a regex over raw text) so a `../../` that only appears
// inside a string literal — a guard's injected RED fixture, an eslint rule
// pattern — is not mistaken for an import.
const REPO_ROOT = resolve(".");
const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const SCAN_DIRS = ["test/js", "foliplus/js", "script", "config"];

/** Whether a module specifier reaches two or more parent levels (`../../`).
 *  A single `../` is one level and stays allowed (a fixture inside the same
 *  subtree may name a sibling by relative path). */
const isDeepRelative = (spec: string): boolean => spec.startsWith("../../");

/** One deep-relative specifier hit: the 1-based line and the specifier text. */
type Hit = { line: number; specifier: string };

/** Collect deep-relative module specifiers from one file's AST. The file is
 *  parsed with the shared kit, so string literals are never treated as
 *  imports and a comment cannot be a match.
 *
 *  A cheap pre-filter skips the AST for the overwhelming majority of files:
 *  a deep-relative specifier is written with forward slashes and two parent
 *  segments, so a file with no `"../../` (or `'../../`) anywhere cannot carry
 *  one. Without the pre-filter the scan parses every tracked source with the
 *  TypeScript AST, which is what made the guard exceed the test timeout when
 *  other tree-walking guards run concurrently. */
const deepRelativeHits = (rel: string, text: string): Hit[] => {
  if (!text.includes('"../../') && !text.includes("'../../")) return [];
  const sf = sourceFile(rel, text);
  const hits: Hit[] = [];
  const record = (node: ts.Node, spec: string): void => {
    if (!isDeepRelative(spec)) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    hits.push({ line, specifier: spec });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (ts.isStringLiteral(spec)) record(spec, spec.text);
    } else if (ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec && ts.isStringLiteral(spec)) record(spec, spec.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const arg = node.arguments[0];
      const isImportKeyword = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if ((isImportKeyword || isRequire) && ts.isStringLiteral(arg)) {
        record(arg, arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

describe("no deep parent-dir chains in import/export specifiers", () => {
  it("finds no 2+ ../ specifier in any scanned source file", () => {
    const hits: string[] = [];
    for (const dir of SCAN_DIRS) {
      for (const file of walkFiles(resolve(REPO_ROOT, dir), {
        skip: new Set(["node_modules"]),
        extensions: [...SOURCE_EXT],
      })) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        for (const h of deepRelativeHits(rel, readFileSync(file, "utf-8"))) {
          hits.push(
            `${rel}:${h.line}: deep relative import specifier "${h.specifier}"`,
          );
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("flags an injected 2+ chain and allows a 1-segment import (RED)", () => {
    expect(deepRelativeHits("a.ts", 'import x from "../../x.js";')).toHaveLength(1);
    expect(deepRelativeHits("a.ts", 'import x from "../../../x.js";')).toHaveLength(1);
    expect(deepRelativeHits("a.ts", 'import x from "../x.js";')).toHaveLength(0);
  });

  it("flags export-from, require and dynamic-import specifiers too", () => {
    expect(deepRelativeHits("a.ts", 'export { x } from "../../x.js";')).toHaveLength(1);
    expect(deepRelativeHits("a.ts", 'const x = require("../../x.js");')).toHaveLength(
      1,
    );
    expect(deepRelativeHits("a.ts", 'const x = import("../../x.js");')).toHaveLength(1);
    expect(deepRelativeHits("a.ts", 'const x = require("../x.js");')).toHaveLength(0);
  });

  it("ignores a deep chain inside a string literal, not an import", () => {
    expect(
      deepRelativeHits("a.ts", "const s = 'import x from \"../../x.js\";';"),
    ).toHaveLength(0);
    expect(deepRelativeHits("a.ts", '// import x from "../../x.js";')).toHaveLength(0);
  });
});
