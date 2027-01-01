// test/js/guard/typeof-string-single-source — the string gate has one home.
//
// The data layer asks one question in several places: is this a string, and is
// it a usable non-empty / non-blank one? Intent validation (intent.ts), the
// persisted layer-order parser (model/doc.ts), the filter grammar
// (model/filterParse.ts, resolve/filterFeature.ts, resolve/filterEval.ts), the
// dimension adapters (resolve/dimension/*), the filter runtime
// (runtime/filterRuntime.ts), the persistence record and the pane-spec
// injection gate (runtime/pane.ts) all answer it through the shared gate. The
// one implementation lives in platform/string.ts (the persistence kernel may
// import only relative kernel modules or #platform/*); core/value/index.ts
// re-exports the three predicates directly from #platform/string.js, so the core
// value barrel's export surface is unchanged without a forwarding module
// (core/value/string.ts is removed). A second inline `typeof x === "string"`
// expression, or a second local string predicate, would let the answers drift.
// This guard fails on either, and on a stale allowlist entry.
//
// Scope is core/layer and core/persistence: the OT-08 audit domain and the
// persistence record that stores declared write paths. It is NOT all of core:
// this string gate was migrated domain-by-domain and core/geocode,
// core/leaflet, core/event, core/overlay and core/lifecycle still spell their
// own `typeof x === "string"` (each a separate follow-up). The guard protects
// the two domains it covers so a regression there is caught today without
// claiming a core-wide zero that is not true.
//
// Detection is AST-based on purpose: a regex `typeof\s+\w+` misses a dotted
// operand (`typeof record.kind`), a cast (`typeof (x as T).v`) and a union
// (`typeof (a ?? b)`), which is exactly the second-answer shape that drifted
// before the regex-only sweep reported a false "0 remaining". The AST sees the
// expression, so every operand spelling is caught.
import { sourceFile } from "./kit/ast.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CORE = resolve(process.cwd(), "foliplus", "js", "core");
/** The domains this guard protects. Other core domains still carry raw
 *  checks; they are separate follow-ups and not a claim of core-wide zero. */
const ROOTS = ["layer", "persistence"] as const;

const sources = (
  roots: readonly string[] = ROOTS,
  base: string = CORE,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const root of roots) {
    const dir = resolve(base, root);
    for (const file of walkFiles(dir, { extensions: [".ts"] })) {
      out[`${root}/${relative(dir, file).replace(/\\/g, "/")}`] = readFileSync(
        file,
        "utf8",
      );
    }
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
 *  every remaining copy in core/layer and core/persistence was folded into the
 *  shared predicate. */
const ALLOWED: Readonly<Record<string, string>> = {};

/** Files that spell a raw typeof-string check, minus the reviewed allowlist. */
const offenders = (files: Record<string, string>): string[] =>
  Object.keys(files)
    .filter(stem => !(stem in ALLOWED))
    .filter(stem => stringChecks(files[stem]!) > 0);

describe("typeof-string single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous core/layer + core/persistence tree", () => {
    // A real scan: the layer domain is several dozen modules and persistence
    // adds its record modules, while the string gate lives OUTSIDE both
    // (platform/string.ts; core/value/index.ts re-exports it directly and the
    // old core/value/string.ts shell is gone), so the
    // scan is not made vacuous by the owner being excluded from scope.
    expect(stems.length).toBeGreaterThan(30);
    expect(stems).toContain("layer/intent.ts");
    expect(stems).toContain("layer/resolve/filterEval.ts");
    expect(stems).toContain("layer/runtime/filterRuntime.ts");
    expect(stems).toContain("persistence/record.ts");
    expect(
      stems.filter(stem => stem.startsWith("persistence/")).length,
    ).toBeGreaterThan(3);
  });

  it("leaves the typeof-string check only in the shared predicate", () => {
    expect(offenders(files)).toEqual([]);
  });

  it("keeps the one implementation in platform/string and re-exports it directly from the core value barrel", () => {
    const implementation = readFileSync(
      resolve(process.cwd(), "foliplus", "js", "platform", "string.ts"),
      "utf8",
    );
    expect(stringChecks(implementation)).toBe(3);
    expect(implementation).toContain('typeof value === "string"');
    const barrel = readFileSync(resolve(CORE, "value", "index.ts"), "utf8");
    expect(stringChecks(barrel)).toBe(0);
    expect(barrel).toContain('from "#platform/string.js"');
    expect(barrel).not.toContain("./string.js");
    expect(existsSync(resolve(CORE, "value", "string.ts"))).toBe(false);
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

  it("RED: a raw typeof check written back into a temp copy of persistence is caught", () => {
    // File-level injection on a real temporary copy: the persistence record
    // is the file that previously spelled its own check, so a regression
    // there must turn the guard RED even though core/layer stays clean.
    const dir = mkdtempSync(join(tmpdir(), "typeof-string-guard-"));
    try {
      mkdirSync(join(dir, "persistence"));
      const original = readFileSync(resolve(CORE, "persistence", "record.ts"), "utf8");
      writeFileSync(
        join(dir, "persistence", "record.ts"),
        `${original}\nconst probe = (value: unknown): boolean => typeof value === "string";\n`,
      );
      const injected = sources(["persistence"], dir);
      expect(Object.keys(injected)).toEqual(["persistence/record.ts"]);
      expect(offenders(injected)).toEqual(["persistence/record.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
