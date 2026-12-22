// test/js/guard/jinja-inert — TypeScript emitted into a Jinja template stays Jinja-inert.
//
// Component bundles are inlined into a Jinja2 Template at render time, so two
// TypeScript shapes break rendering before any runtime semantics exist: an ES
// `#` private identifier can be minified into `{#` (`class X { #f` becomes
// `class e{#f`), and a literal `{#` anywhere in the raw source text (comment or
// string included) opens a Jinja comment. Both rules scan the real production
// tree; the injected cases below are the RED evidence that each rule reports.
// Import specifiers such as `#core/...` are string literals, not private
// identifiers, so the AST rule ignores them by design.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");

type Site = { readonly rel: string; readonly line: number; readonly text: string };

/** ES `#` private identifiers (field/method declarations and every access). */
const privateIdentifierSites = (rel: string, source: string): Site[] => {
  const file = ts.createSourceFile(
    rel,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const out: Site[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPrivateIdentifier(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      out.push({ rel, line, text: node.getText(file) });
    }
    node.forEachChild(visit);
  };
  visit(file);
  return out;
};

/** Literal `{#` in RAW text: comments and strings included, because Jinja
 *  parses the emitted bundle before TypeScript strips or resolves anything.
 *  Deliberately not `stripComments`: a comment is exactly where this hides. */
const rawJinjaCommentSites = (rel: string, source: string): Site[] =>
  source
    .split(/\r?\n/)
    .flatMap((text, index) =>
      text.includes("{#") ? [{ rel, line: index + 1, text: text.trim() }] : [],
    );

/** Both rules over one source map; each violation names file, line and shape. */
const jinjaInertViolations = (sources: ReadonlyMap<string, string>): string[] =>
  [...sources].flatMap(([rel, source]) =>
    [...privateIdentifierSites(rel, source), ...rawJinjaCommentSites(rel, source)].map(
      site => `${site.rel}:${site.line}: ${site.text}`,
    ),
  );

const production = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    out.set(relative(JS_ROOT, file).replace(/\\/g, "/"), readFileSync(file, "utf8"));
  }
  return out;
};

const one = (source: string): Map<string, string> => new Map([["injected.ts", source]]);

describe("Jinja-inert TypeScript", () => {
  it("scans a non-trivial production tree", () => {
    const sources = production();
    expect(sources.size).toBeGreaterThan(300);
    // Non-vacuity: the raw text really carries both characters, so a clean
    // result below is a real scan rather than an empty input.
    const raw = [...sources.values()].join("\n");
    expect(raw).toContain("{");
    expect(raw).toContain("#");
  });

  it("has no ES private identifier and no literal Jinja comment opener", () => {
    expect(jinjaInertViolations(production())).toEqual([]);
  });

  it("turns RED on an ES private field", () => {
    expect(jinjaInertViolations(one("class X { #f = 1; }"))).toHaveLength(1);
  });

  it("turns RED on a literal {# in a comment and in a string", () => {
    expect(jinjaInertViolations(one("// class e{#f"))).toHaveLength(1);
    expect(jinjaInertViolations(one('const s = "{#";'))).toHaveLength(1);
  });

  it("stays GREEN on import specifiers and a separated brace", () => {
    expect(
      jinjaInertViolations(one('import { x } from "#core/layer/index.js";')),
    ).toEqual([]);
    expect(jinjaInertViolations(one("// class X { #f"))).toEqual([]);
    expect(jinjaInertViolations(one("class X { private f = 1; }"))).toEqual([]);
  });
});
