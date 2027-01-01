// test/js/guard/finite-predicate-single-source — the finite-number gate has one definition.
//
// The production layers ask one question in many places: can this value drive a
// numeric read? Field inference, ramp classification, filter evaluation,
// feature-field discovery, snapshot normalisation, declared style parsing and
// the panel's number inputs all answer it with core/value/finite.ts. A second
// typeof-number/Number.isFinite expression, or a second local isFiniteNumber
// binding, would let the answers drift. This guard fails on either, and on a
// stale allowlist entry.
//
// Scope is the whole production tree (core + control + ui + platform). The
// canonical module is the one place that must spell the gate, so it is excluded
// from the offender set and asserted to really contain it. ui cannot import
// core/value under the layer boundary, so its own check is an exact allowlist
// with the tier rule as the reason.
import { maskComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = resolve(process.cwd(), "foliplus", "js");
const CANONICAL = "core/value/finite.ts";

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = maskComments(
      readFileSync(file, "utf8"),
    );
  }
  return out;
};

/** Exact copies of the gate expression, in both orders and both polarities:
 *  the positive form and the negated guard-clause form are the same second
 *  answer, so both must be caught. */
const GATE_PATTERNS: readonly RegExp[] = [
  /typeof\s+[\w.$]+\s*===\s*"number"\s*&&\s*Number\.isFinite\(/g,
  /Number\.isFinite\(\s*[\w.$]+\s*\)\s*&&\s*typeof\s+[\w.$]+\s*===\s*"number"/g,
  /typeof\s+[\w.$]+\s*!==?\s*"number"\s*\|\|\s*!Number\.isFinite\(/g,
  /!Number\.isFinite\(\s*[\w.$]+\s*\)\s*\|\|\s*typeof\s+[\w.$]+\s*!==?\s*"number"/g,
];

const gateCopies = (src: string): number =>
  GATE_PATTERNS.reduce((n, re) => n + (src.match(re)?.length ?? 0), 0);

/** Files allowed to spell the gate themselves, with the reason. The one entry
 *  is the ui tier, which cannot import core/value under the layer boundary. */
const ALLOWED: Readonly<Record<string, string>> = {
  "ui/slider/index.ts": "tier rule: ui may not import core/value",
};

/** Whether one module imports the predicate from its one home. */
const importsPredicate = (src: string): boolean => {
  const effects = src.match(/import\s*\{[^}]*\}\s*from\s*"[^"]+";/g) ?? [];
  return effects.some(
    stmt =>
      /\bisFiniteNumber\b/.test(stmt) &&
      /from\s*"\.\/finite\.js";|from\s*"#core\/value\/index\.js";/.test(stmt),
  );
};

describe("finite predicate single source", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(300);
    expect(stems).toContain(CANONICAL);
    expect(stems).toContain("core/layer/resolve/filterEval.ts");
    expect(stems).toContain("control/LayerControl/declared/fill.ts");
    expect(stems).toContain("control/HeatmapControl/manager/persistence.ts");
    expect(stems).toContain("ui/slider/index.ts");
    // The canonical module really contains the gate, so a renamed predicate
    // cannot make the scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain("Number.isFinite(value)");
  });

  it("leaves the gate expression only in the canonical module and allowlist", () => {
    const offenders = stems
      .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
      .filter(stem => gateCopies(files[stem]!) > 0);
    expect(offenders).toEqual([]);
  }, 60_000);

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || gateCopies(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("reports a restored composite gate in a real module (injection RED)", () => {
    // A module that spells the composite again must surface as an offender;
    // otherwise the scan above proves nothing. The canonical module and the
    // allowlisted ui file stay exempt.
    const target = "control/LayerControl/declared/fill.ts";
    const injected = files[target]!.replace(
      "isFiniteNumber(value) && value >= 0 && value <= 1",
      'typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1',
    );
    expect(gateCopies(injected)).toBeGreaterThan(0);
    const offenders = stems
      .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
      .filter(stem => gateCopies(stem === target ? injected : files[stem]!) > 0);
    expect(offenders).toEqual([target]);
  }, 60_000);

  it("has one isFiniteNumber binding and every consumer imports it", () => {
    const binders = stems.filter(stem =>
      /\bconst\s+isFiniteNumber\b/.test(files[stem]!),
    );
    expect(binders).toEqual([CANONICAL]);
    const callers = stems.filter(
      stem => stem !== CANONICAL && /\bisFiniteNumber\s*\(/.test(files[stem]!),
    );
    // A caller that reaches the predicate must get it from the one module
    // (the value barrel or the relative sibling), never from a second copy.
    const unimported = callers.filter(stem => !importsPredicate(files[stem]!));
    expect(unimported).toEqual([]);
  });

  it("detects a duplicate gate in either polarity (self-test)", () => {
    const positive =
      'const isNumeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);';
    const negated =
      'const bad = (v: unknown): boolean => typeof v !== "number" || !Number.isFinite(v);';
    expect(gateCopies(positive)).toBe(1);
    expect(gateCopies(negated)).toBe(1);
  });
});
