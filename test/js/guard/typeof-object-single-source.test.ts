// test/js/guard/typeof-object-single-source — the typeof-object check has one home.
//
// Every production layer narrows an untrusted value to "a non-null object" in
// many places. Platform owns the one predicate (platform/object.ts isObjectLike,
// with asObject for the plain-record question); a second inline
// `typeof x === "object"` expression would let the two answers drift. This
// guard fails on any raw copy outside the canonical module, and on a stale
// allowlist entry.
//
// Scope is the whole production tree (core + control + ui + platform + root).
// The canonical module itself must spell the typeof check, so it is excluded
// from the offender set and asserted to really contain it. The three
// allowlisted modules are the PR #2690 write scope (persistence record/kernel
// and the filter runtime), which is edited elsewhere; their copy is a
// deferred migration, not a second answer by design.
//
// Detection is AST-based on purpose: a regex misses a dotted operand, a cast
// or a union, which are exactly the shapes a text sweep reported as "0
// remaining". The AST sees the expression, so every operand spelling is caught.
import { sourceFile } from "./kit/ast.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const JS_ROOT = resolve(process.cwd(), "foliplus", "js");
const CANONICAL = "platform/object.ts";

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const OBJECT_EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** A raw `typeof <expr> <eq> "object"` (or reversed), in either polarity and
 *  either strict/loose operator. */
const objectCheckNodes = (sf: ts.SourceFile): ts.BinaryExpression[] => {
  const out: ts.BinaryExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && OBJECT_EQUALITY.has(node.operatorToken.kind)) {
      const left = node.left;
      const right = node.right;
      const isObjectSide = (n: ts.Expression): boolean =>
        (ts.isStringLiteral(n) && n.text === "object") ||
        (ts.isNoSubstitutionTemplateLiteral(n) && n.text === "object");
      const isTypeofSide = (n: ts.Expression): boolean => ts.isTypeOfExpression(n);
      if (
        (isTypeofSide(left) && isObjectSide(right)) ||
        (isObjectSide(left) && isTypeofSide(right))
      ) {
        out.push(node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const objectChecks = (src: string): number =>
  objectCheckNodes(sourceFile("probe.ts", src)).length;

/** Files allowed to spell the check themselves, with the reason. All three are
 *  PR #2690 write-scope overlaps: the migration is deferred, not re-designed. */
const ALLOWED: Readonly<Record<string, string>> = {
  "core/persistence/record.ts":
    "PR #2690 write scope (record.ts is edited there); migrate after it lands",
  "core/persistence/kernel.ts":
    "PR #2690 write scope (kernel.ts is edited there); migrate after it lands",
  "core/layer/runtime/filterRuntime.ts":
    "PR #2690 write scope (filterRuntime.ts is edited there); migrate after it lands",
};

/** The stems that spell a raw check: the canonical module is excluded (it is
 *  the gate itself); every allowlisted stem is excluded by its reason. */
const offendersOf = (files: Readonly<Record<string, string>>): string[] =>
  Object.keys(files)
    .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
    .filter(stem => objectChecks(files[stem]!) > 0);

describe("typeof-object single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(300);
    expect(stems).toContain(CANONICAL);
    expect(stems).toContain("platform/dom.ts");
    expect(stems).toContain("runtime/index.ts");
    expect(stems).toContain("core/geocode/registry.ts");
    expect(stems).toContain("core/layer/model/doc.ts");
    expect(stems).toContain("control/LayerControl/declared/face.ts");
    expect(stems).toContain("core/layer/geometry.ts");
    expect(stems).toContain("core/persistence/record.ts");
    // The canonical module really contains the check, so a renamed predicate
    // cannot make the offender scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain('typeof value === "object"');
  });

  it("leaves the typeof-object check only in the shared predicate and allowlist", () => {
    expect(offendersOf(files)).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || objectChecks(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("reports a restored check in a real module (injection RED)", () => {
    const target = "control/LayerControl/declared/fill.ts";
    const injected = files[target]!.replace(
      "!isObjectLike(layer)",
      '!(typeof layer === "object" && layer !== null)',
    );
    expect(objectChecks(injected)).toBeGreaterThan(0);
    expect(offendersOf({ ...files, [target]: injected })).toEqual([target]);
  }, 60_000);

  it("detects a raw check in every operand spelling (self-test)", () => {
    const simple = 'const a = (v: unknown): boolean => typeof v === "object";';
    const negated = 'const b = (v: unknown): boolean => typeof v !== "object";';
    const dotted = 'const c = (r: { k: unknown }): boolean => typeof r.k === "object";';
    const cast =
      'const d = (v: unknown): boolean => typeof (v as { value?: unknown }).value === "object";';
    const union =
      'const e = (a?: unknown, b?: unknown): boolean => typeof (a ?? b) === "object";';
    const loose = 'const f = (v: unknown): boolean => typeof v == "object";';
    const reversed = 'const g = (v: unknown): boolean => "object" === typeof v;';
    expect(objectChecks(simple)).toBe(1);
    expect(objectChecks(negated)).toBe(1);
    expect(objectChecks(dotted)).toBe(1);
    expect(objectChecks(cast)).toBe(1);
    expect(objectChecks(union)).toBe(1);
    expect(objectChecks(loose)).toBe(1);
    expect(objectChecks(reversed)).toBe(1);
  });

  it("ignores a comment and a non-object literal comparison (self-test)", () => {
    const comment = '// typeof v === "object" is the canonical gate';
    expect(objectChecks(maskComments(comment))).toBe(0);
    const other = 'const h = (v: unknown): boolean => typeof v === "string";';
    expect(objectChecks(other)).toBe(0);
  });
});
