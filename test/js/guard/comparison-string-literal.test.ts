// test/js/guard/comparison-string-literal — a string literal compared with
// `===`, `!==` or `case` must not repeat across production code unless the
// value belongs to a vocabulary table.
//
// Rule (s4-strlit-1): a string literal in a comparison position whose value
// appears two or more times in the production tree and is not owned by an
// `as const` vocabulary table is RED. A value sitting in a table is owned only
// when a comparison actually reads it through a table member (`TABLE.A`); a
// coincidental `as const` string cannot cover raw literals. One-off comparisons
// are out of scope (D class in the adjudication: single-use branches and
// messages). Values that are host-protocol strings (typeof results, DOM
// event/tag names, CSS keywords, GeoJSON type names) or grammar punctuation
// are named in the exact allowlist below with the reason they do not belong in
// a vocabulary table; the allowlist is stale-checked, every row needs a
// reasoned decision, and an injected repeated literal is RED.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

type AllowlistEntry = { readonly value: string; readonly reason: string };

const ALLOWLIST: readonly AllowlistEntry[] = [
  // ── host protocol (typeof operands, DOM, CSS, GeoJSON) ────────────────────
  {
    value: "function",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "undefined",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "object",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "click",
    reason:
      "outside-press phase and overlay dismissOn tag (click vs mousedown): the host DOM event name they are derived from, not a foliplus vocabulary",
  },
  {
    value: "mousedown",
    reason:
      "DOM event type name dispatched and listened for through the host DOM API, not a foliplus vocabulary",
  },
  {
    value: "input",
    reason:
      "DOM tag name: the host input element tag, also the slider input kind derived from it; a host element name, not a foliplus vocabulary",
  },
  {
    value: "textarea",
    reason: "DOM tag name: the host textarea element, a standard HTML tag name",
  },
  {
    value: "select",
    reason: "DOM tag name: the host select element, a standard HTML tag name",
  },
  {
    value: "button",
    reason: "DOM tag name: the host button element, a standard HTML tag name",
  },
  {
    value: "IMG",
    reason: "DOM tagName (uppercase): the host img element, a standard HTML tag name",
  },
  {
    value: "CANVAS",
    reason:
      "DOM tagName (uppercase): the host canvas element, a standard HTML tag name",
  },
  {
    value: "rgb(0, 0, 0)",
    reason:
      "canvas/CSS default fill color: a host CSS color value, not a foliplus vocabulary",
  },
  {
    value: "rtl",
    reason:
      "computed CSS direction value: the host writing-direction keyword read from computed style",
  },
  {
    value: "bold",
    reason: "CSS font-weight keyword: a host CSS keyword, not a foliplus vocabulary",
  },
  {
    value: "normal",
    reason:
      "CSS font-weight keyword and glyph-content sentinel from font data: host font protocol values",
  },
  {
    value: "fill",
    reason:
      "CSS/SVG property name compared on a computed-style property string: the host CSS property protocol, not a foliplus vocabulary",
  },
  {
    value: "boolean",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "number",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "string",
    reason:
      "typeof result string: the JavaScript language value returned by typeof, not a foliplus vocabulary",
  },
  {
    value: "",
    reason:
      "empty-string sentinel: the absence of a value, a general JavaScript convention rather than a vocabulary word",
  },
  {
    value: "MultiPoint",
    reason:
      "GeoJSON geometry type: the external GeoJSON specification value, not a foliplus vocabulary",
  },
  {
    value: "Point",
    reason:
      "GeoJSON geometry type: the external GeoJSON specification value, not a foliplus vocabulary",
  },
  {
    value: "Polygon",
    reason:
      "GeoJSON geometry type: the external GeoJSON specification value, not a foliplus vocabulary",
  },
  {
    value: "true",
    reason:
      'ARIA/data attribute string value: the host DOM attribute value "true" is a protocol string',
  },
  {
    value: "*",
    reason:
      "wildcard sentinel in DOM query selectors and keyboard-ownership key sets, a host wildcard convention",
  },
  // ── grammar punctuation ──────────────────────────────────────────────────
  {
    value: ".",
    reason:
      "geocode normalizer expression grammar punctuation: parser token, not a vocabulary word",
  },
  {
    value: "[",
    reason:
      "geocode normalizer expression grammar punctuation: parser token, not a vocabulary word",
  },
];

const isStringLiteralNode = (
  node: ts.Node | undefined,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  node !== undefined &&
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));

const stringValueOf = (node: ts.Node | undefined): string | null => {
  if (!node) return null;
  if (isStringLiteralNode(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return stringValueOf(node.expression);
  return null;
};

const isAsConst = (node: ts.AsExpression, sf: ts.SourceFile): boolean =>
  node.type.getText(sf).trim() === "const";

/** The expression behind an `as const` (optionally wrapped in satisfies). */
const asConstTarget = (
  node: ts.Expression,
  sf: ts.SourceFile,
): ts.Expression | null => {
  if (ts.isAsExpression(node) && isAsConst(node, sf)) return node.expression;
  if (ts.isSatisfiesExpression(node)) return asConstTarget(node.expression, sf);
  return null;
};

const memberNameOf = (name: ts.PropertyName): string | null =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : null;

/** `as const` tables in production: table name -> member name -> string value.
 *  A member is only an owner when a comparison actually reads it through the
 *  table (see `ownedVocabValues`); merely sitting in an `as const` object is
 *  not enough. */
const collectVocabTables = (
  sources: ReadonlyMap<string, string>,
): Map<string, Map<string, string>> => {
  const tables = new Map<string, Map<string, string>>();
  for (const [file, source] of sources) {
    const sf = sourceFile(file, source);
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const target = asConstTarget(node.initializer, sf);
        const members = new Map<string, string>();
        if (target && ts.isObjectLiteralExpression(target)) {
          for (const property of target.properties) {
            if (ts.isPropertyAssignment(property)) {
              const value = stringValueOf(property.initializer);
              const name = memberNameOf(property.name);
              if (value !== null && name !== null) members.set(name, value);
            }
          }
        } else if (target && ts.isArrayLiteralExpression(target)) {
          target.elements.forEach((element, index) => {
            const value = stringValueOf(element);
            if (value !== null) members.set(String(index), value);
          });
        }
        if (members.size > 0) {
          const existing = tables.get(node.name.text);
          if (existing) for (const [name, value] of members) existing.set(name, value);
          else tables.set(node.name.text, members);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return tables;
};

/** Every string value inside any `as const` object or array in production. */
const collectVocabValues = (sources: ReadonlyMap<string, string>): Set<string> => {
  const values = new Set<string>();
  for (const members of analyze(sources).tables.values()) {
    for (const value of members.values()) values.add(value);
  }
  return values;
};

/** The table member a comparison operand reads through, or null when the
 *  operand is not a member access on a known `as const` table. */
const memberValueOf = (
  node: ts.Node | undefined,
  tables: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string | null => {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node)) return memberValueOf(node.expression, tables);
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return tables.get(node.expression.text)?.get(node.name.text) ?? null;
  }
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const argument = node.argumentExpression;
    if (isStringLiteralNode(argument)) {
      return tables.get(node.expression.text)?.get(argument.text) ?? null;
    }
  }
  return null;
};

/** Values that some comparison reads through an `as const` table member. */
const ownedVocabValues = (
  sources: ReadonlyMap<string, string>,
  tables: ReadonlyMap<string, ReadonlyMap<string, string>> = collectVocabTables(
    sources,
  ),
): Set<string> => {
  const owned = new Set<string>();
  const record = (node: ts.Node | undefined): void => {
    const value = memberValueOf(node, tables);
    if (value !== null) owned.add(value);
  };
  for (const [file, source] of sources) {
    const sf = sourceFile(file, source);
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (
          operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
        ) {
          record(node.left);
          record(node.right);
        }
      } else if (ts.isCaseClause(node)) {
        record(node.expression);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return owned;
};

type ComparisonHit = {
  readonly value: string;
  readonly file: string;
  readonly line: number;
  readonly kind: "binary" | "case";
};

const comparisonHits = (sources: ReadonlyMap<string, string>): ComparisonHit[] => {
  const hits: ComparisonHit[] = [];
  for (const [file, source] of sources) {
    const sf = sourceFile(file, source);
    const record = (
      value: string,
      node: ts.Node,
      kind: ComparisonHit["kind"],
    ): void => {
      hits.push({
        value,
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        kind,
      });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (
          operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
        ) {
          const left = stringValueOf(node.left);
          const right = stringValueOf(node.right);
          if (left !== null) record(left, node, "binary");
          else if (right !== null) record(right, node, "binary");
        }
      } else if (ts.isCaseClause(node)) {
        const value = stringValueOf(node.expression);
        if (value !== null) record(value, node, "case");
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
};

type Analysis = {
  readonly hits: ComparisonHit[];
  readonly tables: Map<string, Map<string, string>>;
  readonly owned: Set<string>;
  /** Values with at least two comparison sites that no `as const` table member
   *  owns. A value sitting in a table is NOT covered until a comparison reads
   *  it through the table: coincidental `as const` strings cannot own raw
   *  literals. */
  readonly duplicated: Map<string, ComparisonHit[]>;
};

const ANALYSES = new WeakMap<ReadonlyMap<string, string>, Analysis>();

/** One analysis per sources map: tables, member ownership, comparison sites
 *  and the uncovered duplicates, so the real-tree tests parse the tree once. */
const analyze = (sources: ReadonlyMap<string, string>): Analysis => {
  const cached = ANALYSES.get(sources);
  if (cached) return cached;
  const tables = collectVocabTables(sources);
  const owned = ownedVocabValues(sources, tables);
  const hits = comparisonHits(sources);
  const byValue = new Map<string, ComparisonHit[]>();
  for (const hit of hits) {
    if (owned.has(hit.value)) continue;
    const list = byValue.get(hit.value) ?? [];
    list.push(hit);
    byValue.set(hit.value, list);
  }
  const analysis: Analysis = {
    hits,
    tables,
    owned,
    duplicated: new Map([...byValue].filter(([, list]) => list.length >= 2)),
  };
  ANALYSES.set(sources, analysis);
  return analysis;
};

/** Values with at least two comparison sites that no `as const` table member
 *  owns. A value sitting in a table is NOT covered until a comparison reads it
 *  through the table: coincidental `as const` strings cannot own raw literals. */
const duplicatedUncovered = (
  sources: ReadonlyMap<string, string>,
): Map<string, ComparisonHit[]> => analyze(sources).duplicated;

const uncoveredProblems = (
  sources: ReadonlyMap<string, string>,
  allowlist: readonly AllowlistEntry[] = ALLOWLIST,
): string[] => {
  const allow = new Set(allowlist.map(entry => entry.value));
  const problems: string[] = [];
  for (const [value, hits] of [...duplicatedUncovered(sources)].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (allow.has(value)) continue;
    const sites = hits.map(hit => `${hit.file}:${hit.line}`).join(", ");
    problems.push(
      `uncovered duplicated comparison literal ${JSON.stringify(value)} (${hits.length} sites): ${sites}`,
    );
  }
  return problems;
};

const allowlistProblems = (
  sources: ReadonlyMap<string, string>,
  allowlist: readonly AllowlistEntry[] = ALLOWLIST,
): string[] => {
  const duplicated = duplicatedUncovered(sources);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of allowlist) {
    if (seen.has(entry.value)) {
      problems.push(`duplicate allowlist entry ${JSON.stringify(entry.value)}`);
    }
    seen.add(entry.value);
    if (entry.reason.trim().length < 20) {
      problems.push(
        `allowlist entry ${JSON.stringify(entry.value)} needs a reasoned decision (at least 20 characters)`,
      );
    }
    if (!duplicated.has(entry.value)) {
      problems.push(
        `allowlist entry ${JSON.stringify(entry.value)} is stale: no uncovered duplicated comparison literal`,
      );
    }
  }
  return problems;
};

const synthetic = (source: string): ReadonlyMap<string, string> =>
  new Map([["foliplus/js/synthetic.ts", source]]);

describe("comparison string literal vocabulary", () => {
  const sources = productionSources(ROOT);

  it("scans the real production tree and finds comparison literals", () => {
    expect(sources.size).toBeGreaterThan(400);
    const analysis = analyze(sources);
    expect(analysis.hits.length).toBeGreaterThan(300);
    expect(collectVocabValues(sources).size).toBeGreaterThan(100);
    expect(analysis.duplicated.size).toBeGreaterThan(20);
  }, 60_000);

  it("keeps no repeated comparison literal outside a vocabulary table or the allowlist", () => {
    expect(
      uncoveredProblems(sources),
      "a repeated string literal in ===/!==/case must belong to an as const vocabulary table or be named in the allowlist with a reason",
    ).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact, non-empty, reasoned and non-stale", () => {
    expect(ALLOWLIST.length).toBeGreaterThanOrEqual(20);
    expect(allowlistProblems(sources)).toEqual([]);
  }, 60_000);

  it("RED: a repeated uncovered literal compared with === is reported", () => {
    const problems = uncoveredProblems(
      synthetic(
        'const check = (x: string): boolean => x === "brand-new" || x !== "brand-new";',
      ),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"brand-new"');
    expect(problems[0]).toContain("2 sites");
  });

  it("RED: a repeated uncovered literal in a case clause is reported", () => {
    const problems = uncoveredProblems(
      synthetic(
        'const check = (x: string): number => { switch (x) { case "brand-new": return 1; default: if (x === "brand-new") return 2; return 0; } };',
      ),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"brand-new"');
  });

  it("GREEN: a one-off comparison literal is out of scope", () => {
    expect(
      uncoveredProblems(
        synthetic('const check = (x: string): boolean => x === "only-once";'),
      ),
    ).toEqual([]);
  });

  it("GREEN: a repeated literal compared through an as const table member passes", () => {
    expect(
      uncoveredProblems(
        synthetic(
          'const KIND = { A: "brand-new" } as const;\nconst check = (x: string): boolean => x === KIND.A || x !== KIND.A;',
        ),
      ),
    ).toEqual([]);
  });

  it("RED: a table value compared as a raw literal is not owned by the table", () => {
    const problems = uncoveredProblems(
      synthetic(
        'const KIND = { A: "brand-new" } as const;\nconst check = (x: string): boolean => x === "brand-new" || x !== "brand-new";',
      ),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"brand-new"');
  });

  it("RED: a table member referenced outside a comparison does not own raw comparisons", () => {
    const problems = uncoveredProblems(
      synthetic(
        'const KIND = { A: "brand-new" } as const;\nconst make = (): string => KIND.A;\nconst check = (x: string): boolean => x === "brand-new" || x !== "brand-new";',
      ),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"brand-new"');
  });

  it("RED: a stale or short-reasoned allowlist entry is reported", () => {
    const problems = allowlistProblems(
      synthetic('const check = (x: string): boolean => x === "only-once";'),
      [{ value: "only-once", reason: "short" }],
    );
    expect(
      problems.some(problem => problem.includes("needs a reasoned decision")),
    ).toBe(true);
    expect(problems.some(problem => problem.includes("is stale"))).toBe(true);
  });

  it("RED: a duplicate allowlist entry is reported", () => {
    const problems = allowlistProblems(
      synthetic(
        'const check = (x: string): boolean => x === "brand-new" || x !== "brand-new";',
      ),
      [
        { value: "brand-new", reason: "a deliberately long enough reasoned decision" },
        { value: "brand-new", reason: "another deliberately long reasoned decision" },
      ],
    );
    expect(
      problems.some(problem => problem.includes("duplicate allowlist entry")),
    ).toBe(true);
  });
});
