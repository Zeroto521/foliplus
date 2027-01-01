// test/js/guard/typeof-string-single-source — the string gate has one home.
//
// Every production layer asks one question in many places: is this a string,
// and is it a usable non-empty / non-blank one? The one implementation lives
// in platform/string.ts (isString / isNonEmptyString / isNonBlankString),
// which every tier may import: platform is the lowest layer, so core, control,
// ui and platform all reach it (the persistence kernel may import #platform/*
// but not #core/value). Every consumer imports #platform/string.js directly;
// the value barrel (core/value/index.ts) does not re-export the three
// predicates and must never spell the check.
//
// A second inline `typeof x === "string"` expression would let the answers
// drift. This guard fails on any raw copy anywhere in foliplus/js. The only
// exempt file is the canonical module itself, which must spell the check.
// There is no allowlist: the old tier-blocked exceptions (platform/color.ts,
// ui/label/labelControl.ts) now import the platform gate directly.
//
// Detection is AST-based on purpose: a regex `typeof\s+\w+` misses a dotted
// operand (`typeof record.kind`), a cast (`typeof (x as T).v`) and a union
// (`typeof (a ?? b)`), which is exactly the second-answer shape that drifted
// before the regex-only sweep reported a false "0 remaining". The AST sees the
// expression, so every operand spelling is caught.
import { sourceFile } from "./kit/ast.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const JS_ROOT = resolve(process.cwd(), "foliplus", "js");
const CANONICAL = "platform/string.ts";
const VALUE_BARREL = "core/value/index.ts";
const REMOVED_SHELL = "core/value/string.ts";
const PREDICATES = ["isString", "isNonEmptyString", "isNonBlankString"];

const sources = (root: string = JS_ROOT): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(root, { extensions: [".ts"] })) {
    out[relative(root, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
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

/** Names a file re-exports from #platform/string.js through a named export
 *  declaration. Empty for the value barrel, which stays out of the gate. */
const barrelStringReexports = (src: string): string[] => {
  const sf = sourceFile("core/value/index.ts", src);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "#platform/string.js" &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const spec of node.exportClause.elements) hits.push(spec.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** The string predicates a file imports through the value barrel. Every
 *  consumer must import #platform/string.js directly instead. */
const stringImportsFromBarrel = (src: string): string[] => {
  const sf = sourceFile("probe.ts", src);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "#core/value/index.js" &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const spec of node.importClause.namedBindings.elements) {
        if (PREDICATES.includes(spec.name.text)) hits.push(spec.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** No file needs a tier exception any more: platform/string.ts is importable
 *  by every layer, so the offender set is empty by construction. Kept as an
 *  empty map so a future entry still gets the stale-entry check. */
const ALLOWED: Readonly<Record<string, string>> = {};

/** The stems that spell a raw check: the canonical module is excluded (it is
 *  the gate itself); every allowlisted stem is excluded by its reason. The
 *  value barrel is deliberately NOT excluded — it must stay free of the raw
 *  check, and if one is reintroduced there this guard reports it. */
const offendersOf = (files: Readonly<Record<string, string>>): string[] =>
  Object.keys(files)
    .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
    .filter(stem => stringChecks(files[stem]!) > 0);

describe("typeof-string single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    // A real scan across all four tiers: the gate lives in platform/string and
    // the canonical module really spells the check, so the scan is neither
    // empty nor made vacuous by the owner being excluded.
    expect(stems.length).toBeGreaterThan(300);
    expect(stems).toContain(CANONICAL);
    expect(stems).toContain(VALUE_BARREL);
    expect(stems).not.toContain(REMOVED_SHELL);
    expect(stems).toContain("core/layer/intent.ts");
    expect(stems).toContain("core/layer/runtime/filterRuntime.ts");
    expect(stems).toContain("core/persistence/record.ts");
    expect(stems).toContain("control/LayerControl/declared/fill.ts");
    expect(stems).toContain("core/geocode/normalizer.ts");
    expect(stems).toContain("core/overlay/hint.ts");
    expect(stems).toContain("platform/color.ts");
    expect(stems).toContain("ui/label/labelControl.ts");
    // The canonical module really contains the gate — exactly the three
    // predicate definitions — so a renamed predicate cannot make the offender
    // scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain('typeof value === "string"');
    expect(stringChecks(files[CANONICAL]!)).toBe(3);
  });

  it("leaves the typeof-string check only in the shared predicate", () => {
    expect(offendersOf(files)).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || stringChecks(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("keeps the value barrel free of the string gate (no re-export)", () => {
    // The value barrel must not forward the three predicates (no direct
    // re-export, no forwarding module) and never spells the check itself; the
    // single implementation stays in platform/string and every consumer imports
    // #platform/string.js directly.
    expect(files[VALUE_BARREL]).toBeDefined();
    const barrelCode = maskComments(files[VALUE_BARREL]!);
    expect(stringChecks(files[VALUE_BARREL]!)).toBe(0);
    expect(barrelStringReexports(files[VALUE_BARREL]!)).toEqual([]);
    for (const name of PREDICATES) {
      expect(barrelCode).not.toContain(name);
    }
    expect(barrelCode).not.toContain("#platform/string.js");
    expect(barrelCode).not.toContain("./string.js");
    expect(files[REMOVED_SHELL]).toBeUndefined();
    expect(files[CANONICAL]).toContain('typeof value === "string"');
  });

  it("has no production import of the string gate through the value barrel", () => {
    const viaBarrel = Object.keys(files).flatMap(stem =>
      stringImportsFromBarrel(files[stem]!).map(name => `${stem}:${name}`),
    );
    expect(viaBarrel).toEqual([]);
  });

  it("RED: a barrel re-export or a barrel import of the gate is caught", () => {
    const injected = `${files[VALUE_BARREL]}\nexport { isString } from "#platform/string.js";\n`;
    expect(barrelStringReexports(injected)).toEqual(["isString"]);
    const consumer = 'import { isNonEmptyString } from "#core/value/index.js";';
    expect(stringImportsFromBarrel(consumer)).toEqual(["isNonEmptyString"]);
    const platformDirect = 'import { isString } from "#platform/string.js";';
    expect(stringImportsFromBarrel(platformDirect)).toEqual([]);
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

  it("RED: a raw typeof check written back into a temp copy of persistence is caught", () => {
    // File-level injection on a real temporary copy: the persistence record
    // is the file that previously spelled its own check, so a regression
    // there must turn the guard RED even though core/layer stays clean.
    const dir = mkdtempSync(join(tmpdir(), "typeof-string-guard-"));
    try {
      mkdirSync(join(dir, "persistence"));
      const original = readFileSync(
        resolve(JS_ROOT, "core", "persistence", "record.ts"),
        "utf8",
      );
      writeFileSync(
        join(dir, "persistence", "record.ts"),
        `${original}\nconst probe = (value: unknown): boolean => typeof value === "string";\n`,
      );
      const injected = sources(dir);
      expect(Object.keys(injected)).toEqual(["persistence/record.ts"]);
      expect(offendersOf(injected)).toEqual(["persistence/record.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
