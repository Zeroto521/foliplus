// test/js/guard/clamp-single-source — the clamp composite has one home.
//
// Every production layer clamps a number into a range. The shared helper is
// platform/math.ts clamp(value, min, max), the lowest-tier pure numeric helper
// every layer imports directly. A hand-spelled composite `Math.max(lo, Math.min(hi, x))`
// or `Math.min(hi, Math.max(lo, x))` is a second answer that agrees with clamp
// only while lo <= hi and x is not NaN: with inverted bounds (lo > hi)
// `Math.min(hi, Math.max(lo, x))` returns hi (the max) while clamp returns lo
// (the min), and with inverted bounds plus x = NaN both composites return NaN
// while clamp returns lo. It also drifts as soon as one call site is changed.
// This guard fails on any raw composite outside the canonical module and the
// exact allowlist, and on a stale allowlist entry.
//
// Scope is the whole production tree (core + control + ui + platform).
// Detection is AST-based on purpose: a regex misses a wrapped call, a cast or
// a multiline operand. The canonical module itself must spell the composite
// (it IS the helper), so it is excluded from the offender set and asserted to
// really contain it.
import { sourceFile } from "./kit/ast.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const JS_ROOT = resolve(process.cwd(), "foliplus", "js");
const CANONICAL = "platform/math.ts";

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const isMathCall = (node: ts.Expression, name: string): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "Math" &&
  node.expression.name.text === name;

/** A two-argument Math.max/min whose argument is the opposite two-argument
 *  Math.min/max call — the clamp composite in either polarity and either
 *  argument order. */
const clampNodes = (sf: ts.SourceFile): ts.CallExpression[] => {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length === 2) {
      const isMax = isMathCall(node, "max");
      const isMin = isMathCall(node, "min");
      if (isMax || isMin) {
        const inner = isMax ? "min" : "max";
        if (
          node.arguments.some(
            arg => isMathCall(arg, inner) && arg.arguments.length === 2,
          )
        ) {
          out.push(node);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const clampCopies = (src: string): number =>
  clampNodes(sourceFile("probe.ts", src)).length;

/** Files allowed to spell the composite themselves, with the reason. */
const ALLOWED: Readonly<Record<string, string>> = {
  "control/LayerControl/ui/style/originalColor.ts":
    "PR #2690 write scope: style/originalColor is edited on that branch; deferred migration, not a second answer by design",
  "core/layer/resolve/dimension/zoomRange.ts":
    "dynamic bounds: Math.min(Math.max(declared.min, mapMin), mapMax) returns mapMax when declared.min > mapMax, while clamp returns declared.min; the point fallback intentionally keeps the original edge, so the two are not equivalent",
};

/** The stems that spell a raw composite: the canonical module is excluded
 *  (it is the helper itself); every allowlisted stem is excluded by its reason. */
const offendersOf = (files: Readonly<Record<string, string>>): string[] =>
  Object.keys(files)
    .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
    .filter(stem => clampCopies(files[stem]!) > 0);

describe("clamp single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(300);
    expect(stems).toContain(CANONICAL);
    expect(stems).toContain("core/layer/command/operation.ts");
    expect(stems).toContain("control/ExportControl/crop.ts");
    expect(stems).toContain("control/HeatmapControl/ui/control.ts");
    expect(stems).toContain("core/value/classify.ts");
    expect(stems).toContain("ui/placement/index.ts");
    expect(stems).toContain("platform/color.ts");
    expect(stems).toContain("core/layer/resolve/dimension/zoomRange.ts");
    // The canonical module really contains the composite, so a renamed helper
    // cannot make the offender scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain("Math.min(Math.max(value, min), max)");
    expect(clampCopies(files[CANONICAL]!)).toBeGreaterThan(0);
  });

  it("leaves the clamp composite only in the canonical module and allowlist", () => {
    expect(offendersOf(files)).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || clampCopies(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("reports a restored composite in a real module (injection RED)", () => {
    // Injecting the exact shape this guard exists to ban into a scanned
    // module must surface it as an offender; otherwise the scan above is
    // vacuous. A copy in the canonical module stays exempt (it is the helper).
    const target = "control/ExportControl/crop.ts";
    const injected = files[target]!.replace(
      "clamp(r.left + Math.floor(dx), 0, mapRect.width - r.width)",
      "Math.max(0, Math.min(mapRect.width - r.width, r.left + Math.floor(dx)))",
    );
    expect(clampCopies(injected)).toBeGreaterThan(0);
    expect(offendersOf({ ...files, [target]: injected })).toEqual([target]);
  }, 60_000);

  it("detects the composite in either polarity and either argument order (self-test)", () => {
    const maxMin = "const a = Math.max(0, Math.min(1, x));";
    const minMax = "const b = Math.min(1, Math.max(0, x));";
    const reversed = "const c = Math.max(Math.min(1, x), 0);";
    expect(clampCopies(maxMin)).toBe(1);
    expect(clampCopies(minMax)).toBe(1);
    expect(clampCopies(reversed)).toBe(1);
  });

  it("ignores plain min/max, a three-argument inner call and a comment (self-test)", () => {
    const plainMax = "const d = Math.max(a, b);";
    const plainMin = "const e = Math.min(a, b);";
    const threeArgInner = "const f = Math.max(0, Math.min(a, b, c));";
    expect(clampCopies(plainMax)).toBe(0);
    expect(clampCopies(plainMin)).toBe(0);
    expect(clampCopies(threeArgInner)).toBe(0);
    const comment = "// Math.max(0, Math.min(1, x)) is the old composite";
    expect(clampCopies(maskComments(comment))).toBe(0);
  });

  it("keeps clamp in platform/math with no ui barrel re-export and direct platform imports", () => {
    expect(files["ui/index.ts"]).not.toMatch(/export\s*\{[^}]*\bclamp\b[^}]*\}\s*from/);
    expect(files["ui/math.ts"]).toBeUndefined();
    expect(files["platform/color.ts"]).toContain('import { clamp } from "./math.js";');
    const callers = stems.filter(
      stem =>
        stem !== CANONICAL &&
        /\bclamp\s*\(/.test(files[stem]!) &&
        (stem.startsWith("core/") ||
          stem.startsWith("control/") ||
          stem.startsWith("ui/")),
    );
    expect(callers.length).toBeGreaterThan(0);
    const unimported = callers.filter(stem => {
      const stmts = files[stem]!.match(/import\s*\{[^}]*\}\s*from\s*"[^"]+";/g) ?? [];
      return !stmts.some(
        stmt => /\bclamp\b/.test(stmt) && /from\s*"#platform\/math\.js";/.test(stmt),
      );
    });
    expect(unimported).toEqual([]);
  });
});
