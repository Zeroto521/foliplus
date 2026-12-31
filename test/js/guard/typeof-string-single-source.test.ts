// test/js/guard/typeof-string-single-source — the string gate has one home.
//
// The data layer asks one question in several places: is this a string, and is
// it a usable non-empty / non-blank one? Intent validation (intent.ts), the
// persisted layer-order parser (model/doc.ts), the filter grammar
// (model/filterParse.ts, resolve/filterFeature.ts, resolve/filterEval.ts), the
// dimension adapters (resolve/dimension/*), the filter runtime
// (runtime/filterRuntime.ts) and the pane-spec injection gate
// (runtime/pane.ts) all answer it through core/value/string.ts. A second
// inline `typeof x === "string"` expression, or a second local string
// predicate, would let the answers drift. This guard fails on either, and on a
// stale allowlist entry.
//
// Scope is core/layer (the OT-08 audit domain), not all of core: the finite
// guard is core-wide because the finite gate was folded core-wide, but this
// string gate was migrated domain-by-domain and core/geocode, core/leaflet,
// core/event, core/overlay and core/lifecycle still spell their own
// `typeof x === "string"` (each a separate follow-up). The guard is scoped to
// the domain it protects so a regression inside core/layer is caught today
// without claiming a core-wide zero that is not true.
//
// Detection is AST-based on purpose: a regex `typeof\s+\w+` misses a dotted
// operand (`typeof record.kind`), a cast (`typeof (x as T).v`) and a union
// (`typeof (a ?? b)`), which is exactly the second-answer shape that drifted
// before the regex-only sweep reported a false "0 remaining". The AST sees the
// expression, so every operand spelling is caught.
import { sourceFile } from "./kit/ast.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const LAYER = resolve(process.cwd(), "foliplus", "js", "core", "layer");

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(LAYER, { extensions: [".ts"] })) {
    out[relative(LAYER, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const STRING_EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** A raw `typeof <expr> <eq> "string"` (or reversed), in either polarity and
 *  either strict/loose operator. A TypeOfExpression on one side and a string
 *  literal `"string"` on the other — regardless of how the operand is spelled. */
const stringCheckNodes = (sf: ts.SourceFile): ts.BinaryExpression[] => {
  const out: ts.BinaryExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && STRING_EQUALITY.has(node.operatorToken.kind)) {
      const left = node.left;
      const right = node.right;
      const isStringSide = (n: ts.Expression): boolean =>
        (ts.isStringLiteral(n) && n.text === "string") ||
        (ts.isNoSubstitutionTemplateLiteral(n) && n.text === "string");
      const isTypeofSide = (n: ts.Expression): boolean => ts.isTypeOfExpression(n);
      if (
        (isTypeofSide(left) && isStringSide(right)) ||
        (isStringSide(left) && isTypeofSide(right))
      ) {
        out.push(node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const stringChecks = (src: string): number =>
  stringCheckNodes(sourceFile("probe.ts", src)).length;

/** Files allowed to spell the check themselves, with the reason. Empty today:
 *  every remaining copy in core/layer was folded into the shared predicate. */
const ALLOWED: Readonly<Record<string, string>> = {};

describe("typeof-string single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous core/layer tree", () => {
    // A real scan: the layer domain is several dozen modules, and the string
    // gate lives OUTSIDE it (core/value/string.ts), so the scan below is not
    // made vacuous by the owner being excluded from scope.
    expect(stems.length).toBeGreaterThan(30);
    expect(stems).toContain("intent.ts");
    expect(stems).toContain("resolve/filterEval.ts");
    expect(stems).toContain("runtime/filterRuntime.ts");
  });

  it("leaves the typeof-string check only in the shared predicate", () => {
    const offenders = stems
      .filter(stem => !(stem in ALLOWED))
      .filter(stem => stringChecks(files[stem]!) > 0);
    expect(offenders).toEqual([]);
  });

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || stringChecks(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("detects a raw check in every operand spelling (self-test)", () => {
    const simple = 'const a = (v: unknown): boolean => typeof v === "string";';
    const negated = 'const b = (v: unknown): boolean => typeof v !== "string";';
    const dotted = 'const c = (r: { k: unknown }): boolean => typeof r.k === "string";';
    const cast =
      'const d = (v: unknown): boolean => typeof (v as { value?: unknown }).value === "string";';
    const union =
      'const e = (a?: string, b?: string): boolean => typeof (a ?? b) === "string";';
    const loose = 'const f = (v: unknown): boolean => typeof v == "string";';
    const reversed = 'const g = (v: unknown): boolean => "string" === typeof v;';
    expect(stringChecks(simple)).toBe(1);
    expect(stringChecks(negated)).toBe(1);
    expect(stringChecks(dotted)).toBe(1);
    expect(stringChecks(cast)).toBe(1);
    expect(stringChecks(union)).toBe(1);
    expect(stringChecks(loose)).toBe(1);
    expect(stringChecks(reversed)).toBe(1);
  });

  it("ignores a comment and a non-string literal comparison (self-test)", () => {
    // A comment naming the pattern must not count (maskComments blanks it), and
    // a comparison against a value other than "string" is a different gate.
    const comment = '// typeof v === "string" is the canonical gate';
    expect(stringChecks(maskComments(comment))).toBe(0);
    const other = 'const h = (v: unknown): boolean => typeof v === "number";';
    expect(stringChecks(other)).toBe(0);
  });
});
