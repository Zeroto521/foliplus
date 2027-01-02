// test/js/guard/comparison-string-literal — a string literal compared with
// `===`, `!==` or `case` must not repeat across production code unless the
// value belongs to a vocabulary table.
//
// Rule (s4-strlit-1): a string literal in a comparison position whose value
// appears two or more times in the production tree and is not present in any
// `as const` vocabulary table is RED. One-off comparisons are out of scope
// (D class in the adjudication: single-use branches and messages). Values that
// are host-protocol strings (typeof results, DOM event/tag names, CSS
// keywords, GeoJSON type names) or compile-time union tags are named in the
// exact allowlist below with the reason they do not belong in a vocabulary
// table; the allowlist is stale-checked, every row needs a reasoned decision,
// and an injected repeated literal is RED.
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
      "typeof operand: the typeof result strings are JavaScript language values, not a foliplus vocabulary",
  },
  {
    value: "undefined",
    reason:
      "typeof operand: the typeof result string is a JavaScript language value, not a foliplus vocabulary",
  },
  {
    value: "object",
    reason:
      "typeof operand: the typeof result string is a JavaScript language value, not a foliplus vocabulary",
  },
  {
    value: "click",
    reason:
      "DOM event type name dispatched and listened for through the host DOM API, not a foliplus vocabulary",
  },
  {
    value: "mousedown",
    reason:
      "DOM event type name dispatched and listened for through the host DOM API, not a foliplus vocabulary",
  },
  {
    value: "input",
    reason:
      "DOM event/tag name: the host input element tag and its input event/callback kind",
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
    value: "MultiPoint",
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
  // ── compile-time union tags and internal sentinels ───────────────────────
  {
    value: "style",
    reason:
      "overlay surface kind union tag plus the DOM style attribute/key name (host attribute name), not a persisted vocabulary",
  },
  {
    value: "rename",
    reason:
      "overlay surface kind union tag (openSurface kind) compared at its two dispatch sites; compile-time tag",
  },
  {
    value: "empty",
    reason:
      "FilterView kind, rename reason and inferred field/migratable result tag; compile-time result discriminant",
  },
  {
    value: "stepped",
    reason:
      "FillAuthorScale.kind union tag (continuous | stepped) declared in model/type.ts and config-schema; compile-time tag",
  },
  {
    value: "clear",
    reason:
      "IntentWrite kind / DeleteMode union tag; compile-time tag, not a cross-boundary vocabulary",
  },
  {
    value: "rows",
    reason:
      "FilterView kind union tag (rows | empty) in overlayPanel/filter; compile-time tag",
  },
  {
    value: "trigger",
    reason:
      "listbox activedescendant mode spec union tag (trigger | option); ARIA pattern configuration value",
  },
  {
    value: "cycle",
    reason:
      "listbox triggerKeys mode spec union tag (cycle | activate); compile-time configuration tag",
  },
  {
    value: "single",
    reason:
      "control multiplicity mode union tag (single | multi); compile-time registration tag",
  },
  {
    value: "internal",
    reason: "event listener phase union tag (internal | ...); compile-time tag",
  },
  {
    value: "misuse",
    reason: "event producer result kind union tag (misuse | ...); compile-time tag",
  },
  {
    value: "partitioned",
    reason:
      "layerRegistry partition state union tag (unknown | partitioned); compile-time state tag",
  },
  {
    value: "timeout",
    reason: "timer handle kind union tag (timeout | interval); compile-time handle tag",
  },
  {
    value: "checked",
    reason:
      "checkbox state union tag (checked | unchecked | mixed); compile-time state tag",
  },
  {
    value: "last",
    reason:
      "listbox focusOnOpen spec union tag (first | last); compile-time configuration tag",
  },
  {
    value: "roving",
    reason:
      "listbox cursor mode union tag (roving | ...); ARIA roving-tabindex mode tag",
  },
  {
    value: "center",
    reason:
      "placement origin/align union tag (center | ...); compile-time placement tag",
  },
  {
    value: "hollow",
    reason:
      "button dot kind union tag (hollow | solid) inside the dotClass/nodeClass helpers; compile-time tag",
  },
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

/** Every string value inside any `as const` object or array in production. */
const collectVocabValues = (sources: ReadonlyMap<string, string>): Set<string> => {
  const values = new Set<string>();
  const collectStrings = (node: ts.Node | undefined): void => {
    if (!node) return;
    if (isStringLiteralNode(node)) {
      values.add(node.text);
      return;
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) collectStrings(property.initializer);
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) collectStrings(element);
      return;
    }
    if (ts.isParenthesizedExpression(node)) {
      collectStrings(node.expression);
      return;
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
      collectStrings(node.expression);
      return;
    }
  };
  for (const [file, source] of sources) {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isAsExpression(node) && isAsConst(node, sf)) {
        collectStrings(node.expression);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return values;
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
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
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

/** Values with at least two comparison sites that no `as const` table owns. */
const duplicatedUncovered = (
  sources: ReadonlyMap<string, string>,
): Map<string, ComparisonHit[]> => {
  const vocab = collectVocabValues(sources);
  const byValue = new Map<string, ComparisonHit[]>();
  for (const hit of comparisonHits(sources)) {
    if (vocab.has(hit.value)) continue;
    const list = byValue.get(hit.value) ?? [];
    list.push(hit);
    byValue.set(hit.value, list);
  }
  return new Map([...byValue].filter(([, hits]) => hits.length >= 2));
};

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
    const hits = comparisonHits(sources);
    expect(hits.length).toBeGreaterThan(400);
    expect(collectVocabValues(sources).size).toBeGreaterThan(100);
    expect(duplicatedUncovered(sources).size).toBeGreaterThan(20);
  });

  it("keeps no repeated comparison literal outside a vocabulary table or the allowlist", () => {
    expect(
      uncoveredProblems(sources),
      "a repeated string literal in ===/!==/case must belong to an as const vocabulary table or be named in the allowlist with a reason",
    ).toEqual([]);
  });

  it("keeps the allowlist exact, non-empty, reasoned and non-stale", () => {
    expect(ALLOWLIST.length).toBeGreaterThan(20);
    expect(allowlistProblems(sources)).toEqual([]);
  });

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

  it("GREEN: a repeated literal owned by an as const vocabulary table passes", () => {
    expect(
      uncoveredProblems(
        synthetic(
          'const KIND = { A: "brand-new" } as const;\nconst check = (x: string): boolean => x === "brand-new" || x !== "brand-new";',
        ),
      ),
    ).toEqual([]);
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
