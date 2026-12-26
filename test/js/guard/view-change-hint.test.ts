// test/js/guard/view-change-hint — LAYER_VIEW_CHANGED hints come from the one
// hint-kind table, and internal event names never reach public docs or snippets.
//
// VIEW_CHANGE_HINT_KIND (core/event/const.ts) is the single source: the union is
// derived from it because third-party subscribers compare the values at runtime.
// A hint built from a bare variable, a cast or a template would leave the table
// silently, so every { kind, key } literal must name a table member (or a table
// value). The second half keeps `foliplus:internal:` names out of the public
// docs/snippets: an internal channel is not a public event and must not be
// documented as one. Only identifier property names are recognised: a computed
// or string-named property ({ ["kind"]: ..., key } or { "kind": ..., key }) is
// not treated as a hint. Both scans are AST/text over the real tree; the
// injected cases below keep each rule honest.
import { sourceFile } from "./kit/ast.js";
import { walkFiles, walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { VIEW_CHANGE_HINT_KIND } from "#core/event/index.js";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");
const INTERNAL_PREFIX = "foliplus:internal:";
/** Public surfaces: prose and executable snippets a user reads or copies. */
const PUBLIC_SURFACE = ["doc/source", "test/js/browser"];
const PUBLIC_EXT = [".md", ".rst", ".js", ".ts", ".html"];
const SKIP = new Set(["node_modules", "_build", ".jupyter_cache", "dist", "coverage"]);

const kindValues = new Set<string>(Object.values(VIEW_CHANGE_HINT_KIND));
const kindMembers = new Set(Object.keys(VIEW_CHANGE_HINT_KIND));

/** One { kind, key } literal and whether its kind comes from the table. */
const hintSitesIn = (
  rel: string,
  source: string,
): { rel: string; line: number; kind: string; ok: boolean }[] => {
  const file = sourceFile(rel, source);
  const out: { rel: string; line: number; kind: string; ok: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const assigned = new Map<string, ts.Expression>();
      const shorthand = new Set<string>();
      for (const member of node.properties) {
        if (
          ts.isPropertyAssignment(member) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          assigned.set(member.name.text, member.initializer);
        } else if (ts.isShorthandPropertyAssignment(member)) {
          shorthand.add(member.name.text);
        }
      }
      const names = new Set([...assigned.keys(), ...shorthand]);
      const hasSpread = node.properties.some(ts.isSpreadAssignment);
      // The hint shape is exactly { kind, key } (ViewChangeHint): a row or a
      // branch also carries kind+key but has other fields, so requiring the
      // exact pair is what keeps this scan on the hint, not on every node.
      const kind = assigned.get("kind");
      if (!hasSpread && names.size === 2 && names.has("kind") && names.has("key")) {
        const text = kind ? kind.getText(file) : "kind";
        const line = (kind ?? node).getStart(file);
        const pos = file.getLineAndCharacterOfPosition(line).line + 1;
        const fromMember =
          kind !== undefined &&
          ts.isPropertyAccessExpression(kind) &&
          ts.isIdentifier(kind.expression) &&
          kind.expression.text === "VIEW_CHANGE_HINT_KIND";
        const ok =
          (fromMember &&
            kindMembers.has((kind as ts.PropertyAccessExpression).name.text)) ||
          (kind !== undefined && ts.isStringLiteral(kind) && kindValues.has(kind.text));
        out.push({ rel, line: pos, kind: text, ok });
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return out;
};

const hintSites = (sources: ReadonlyMap<string, string>) =>
  [...sources].flatMap(([rel, src]) => hintSitesIn(rel, src));

/** Hint sites whose kind is produced by a typed helper instead of written
 *  inline. Keyed by file + line + callee; the entry must still match a site. */
type HintAllow = { rel: string; line: number; symbol: string; reason: string };
const HINT_KIND_ALLOWLIST: readonly HintAllow[] = [
  {
    rel: "core/layer/command/effect.ts",
    line: 64,
    symbol: "hintKindOf",
    reason:
      'hintKindOf returns ViewChangeHint["kind"] and only returns VIEW_CHANGE_HINT_KIND members; the call is the typed form of the same table read',
  },
];

const isAllowed = (site: { rel: string; line: number; kind: string }): boolean =>
  HINT_KIND_ALLOWLIST.some(
    entry =>
      entry.rel === site.rel &&
      entry.line === site.line &&
      site.kind.includes(entry.symbol),
  );

const hintViolations = (sources: ReadonlyMap<string, string>): string[] =>
  hintSites(sources)
    .filter(site => !site.ok && !isAllowed(site))
    .map(
      site =>
        `${site.rel}:${site.line}: hint kind is not a VIEW_CHANGE_HINT_KIND value (${site.kind})`,
    );

/** Files of the public surface that name an internal event channel. */
const internalLeaks = (sources: ReadonlyMap<string, string>): string[] =>
  [...sources].filter(([, src]) => src.includes(INTERNAL_PREFIX)).map(([rel]) => rel);

const readMap = (files: string[], base: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of files) {
    out.set(relative(base, file).replace(/\\/g, "/"), readFileSync(file, "utf8"));
  }
  return out;
};

const production = (): Map<string, string> =>
  readMap(walkProductionTs(JS_ROOT), JS_ROOT);

const publicSurface = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const dir of PUBLIC_SURFACE) {
    for (const file of walkFiles(resolve(ROOT, dir), {
      skip: SKIP,
      extensions: PUBLIC_EXT,
    })) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      out.set(rel, readFileSync(file, "utf8"));
    }
  }
  return out;
};

const one = (source: string): Map<string, string> => new Map([["injected.ts", source]]);

describe("view change hint vocabulary", () => {
  it("declares a non-empty, unique, lowercase vocabulary", () => {
    const values = [...kindValues];
    expect(values.length).toBeGreaterThan(0);
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) expect(value).toMatch(/^[a-z]+$/);
  });

  it("scans a non-trivial production tree", () => {
    const sources = production();
    expect(sources.size).toBeGreaterThan(300);
    // Non-vacuity: the hint shape really occurs, so an empty violation list
    // cannot come from a scan that matched nothing.
    expect(hintSites(sources).length).toBeGreaterThanOrEqual(5);
  });

  it("builds every hint from the table", () => {
    expect(hintViolations(production())).toEqual([]);
  });

  it("scans the public surface for internal event names", () => {
    const sources = publicSurface();
    expect(sources.size).toBeGreaterThan(0);
    expect(internalLeaks(sources)).toEqual([]);
  });

  it("keeps every hint-kind allowlist entry live and explained", () => {
    const sites = hintSites(production());
    for (const entry of HINT_KIND_ALLOWLIST) {
      expect(entry.reason.length).toBeGreaterThanOrEqual(30);
      expect(
        sites.some(
          site =>
            site.rel === entry.rel &&
            site.line === entry.line &&
            site.kind.includes(entry.symbol),
        ),
        `${entry.rel}:${entry.line} ${entry.symbol} no longer needs an entry`,
      ).toBe(true);
    }
  });

  it("turns RED on a hint kind outside the vocabulary", () => {
    expect(hintViolations(one(`const h = { kind: "bogus", key: "x" };`))).toHaveLength(
      1,
    );
    expect(
      hintViolations(one(`const h = { kind: VIEW_CHANGE_HINT_KIND.NOPE, key: "x" };`)),
    ).toHaveLength(1);
    expect(hintViolations(one(`const h = { kind: kindVar, key: "x" };`))).toHaveLength(
      1,
    );
    expect(hintViolations(one(`const h = { kind, key };`))).toHaveLength(1);
  });

  it("stays GREEN on table-sourced forms, comments and non-hint shapes", () => {
    expect(
      hintViolations(one(`const h = { kind: VIEW_CHANGE_HINT_KIND.ROW, key: "x" };`)),
    ).toEqual([]);
    expect(hintViolations(one(`const h = { kind: "row", key: "x" };`))).toEqual([]);
    expect(hintViolations(one(`// { kind: "bogus", key: "x" }`))).toEqual([]);
    // Exact shape: a third property or a spread means it is not a hint, even
    // when the kind would otherwise be bogus.
    // Mutation record (2026-12-08): loosening the exact-pair check to a
    // superset (size >= 2) makes this suite RED (2 failed | 6 passed), so the
    // pin is load-bearing. The record names the check, not its source text: a
    // quoted needle would also match this comment and make a grep mutation
    // ambiguous.
    expect(
      hintViolations(one(`const h = { kind: "bogus", key: "x", extra: 1 };`)),
    ).toEqual([]);
    expect(
      hintViolations(one(`const h = { ...base, kind: "bogus", key: "x" };`)),
    ).toEqual([]);
  });

  it("turns RED on an internal event name in a snippet", () => {
    expect(
      internalLeaks(new Map([["snippet.js", `map.on("foliplus:internal:pane", f);`]])),
    ).toEqual(["snippet.js"]);
    expect(
      internalLeaks(
        new Map([["snippet.js", `map.on("foliplus:layer:shown-changedd", f);`]]),
      ),
    ).toEqual([]);
  });
});
