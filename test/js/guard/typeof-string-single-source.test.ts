// test/js/guard/typeof-string-single-source — the string gate has one home.
//
// Every production layer asks one question in many places: is this a string,
// and is it a usable non-empty / non-blank one? Core and control answer it
// through core/value/string.ts (isString / isNonEmptyString /
// isNonBlankString), exported by the value barrel. A second inline
// `typeof x === "string"` expression, or a second local string predicate,
// would let the answers drift. This guard fails on either, and on a stale
// allowlist entry.
//
// Scope is the whole production tree (core + control + ui + platform). The
// canonical module itself is the one place that must spell the typeof check,
// so it is excluded from the offender set and asserted to really contain it.
// The two non-core tiers (platform, ui) cannot import core/value under the
// layer boundary (platform -> ui -> core -> control), so their own checks are
// an exact allowlist with the tier rule as the reason. No other module may
// spell the check: a new copy anywhere in core or control is RED.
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

const JS_ROOT = resolve(process.cwd(), "foliplus", "js");
const CANONICAL = "core/value/string.ts";

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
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

/** Files allowed to spell the check themselves, with the reason. The two
 *  non-core tiers cannot reach the gate: import-boundary forbids platform/ui
 *  from importing core/value. Every other production module imports the
 *  shared predicate instead. */
const ALLOWED: Readonly<Record<string, string>> = {
  "platform/color.ts": "tier rule: platform may not import core/value",
  "ui/label/labelControl.ts": "tier rule: ui may not import core/value",
};

/** The stems that spell a raw check: the canonical module is excluded (it is
 *  the gate itself); every allowlisted stem is excluded by its reason. */
const offendersOf = (files: Readonly<Record<string, string>>): string[] =>
  Object.keys(files)
    .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
    .filter(stem => stringChecks(files[stem]!) > 0);

describe("typeof-string single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    // A real scan across all four tiers: the gate lives in core/value and the
    // allowlisted tier-blocked files still spell their own check, so the scan
    // is neither empty nor made vacuous by the owner being excluded.
    expect(stems.length).toBeGreaterThan(300);
    expect(stems).toContain(CANONICAL);
    expect(stems).toContain("core/layer/intent.ts");
    expect(stems).toContain("control/LayerControl/declared/fill.ts");
    expect(stems).toContain("core/geocode/normalizer.ts");
    expect(stems).toContain("core/overlay/hint.ts");
    expect(stems).toContain("platform/color.ts");
    expect(stems).toContain("ui/label/labelControl.ts");
    // The canonical module really contains the gate, so a renamed predicate
    // cannot make the offender scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain('typeof value === "string"');
  });

  it("leaves the typeof-string check only in the shared predicate and allowlist", () => {
    expect(offendersOf(files)).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || stringChecks(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("reports a restored check in a real module (injection RED)", () => {
    // Injecting the exact shape this guard exists to ban into a scanned
    // module must surface it as an offender; otherwise the scan above is
    // vacuous. A copy in the canonical module stays exempt (it is the gate).
    const target = "control/LayerControl/declared/fill.ts";
    const injected = files[target]!.replace(
      "isNonBlankString(value)",
      'typeof value === "string" && value.trim().length > 0',
    );
    expect(stringChecks(injected)).toBeGreaterThan(0);
    expect(offendersOf({ ...files, [target]: injected })).toEqual([target]);
  }, 60_000);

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
