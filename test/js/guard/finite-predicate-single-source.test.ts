// test/js/guard/finite-predicate-single-source — the finite-number gate has one definition.
//
// The data layer asks one question in many places: can this value drive a
// numeric read? Field inference, ramp classification, filter evaluation,
// feature-field discovery and snapshot normalisation all answer it with
// core/value/finite.ts. A second typeof-number/Number.isFinite expression, or a
// second local isFiniteNumber binding, would let the answers drift. This guard
// fails on either, and on a stale allowlist entry.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CORE = resolve(process.cwd(), "foliplus", "js", "core");
const CANONICAL = "value/finite.ts";

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walk(CORE)) {
    out[relative(CORE, file).replace(/\\/g, "/")] = stripComments(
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

/** Files allowed to spell the gate themselves, with the reason. Empty today:
 *  every remaining copy was folded into the canonical module. */
const ALLOWED: Readonly<Record<string, string>> = {};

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

  it("scans a non-vacuous core tree", () => {
    expect(stems.length).toBeGreaterThan(100);
    expect(stems).toContain(CANONICAL);
    // The canonical module really contains the gate, so a renamed predicate
    // cannot make the scan below pass by finding nothing.
    expect(files[CANONICAL]).toContain("Number.isFinite(value)");
  });

  it("leaves the gate expression only in the canonical module", () => {
    const offenders = stems
      .filter(stem => stem !== CANONICAL && !(stem in ALLOWED))
      .filter(stem => gateCopies(files[stem]!) > 0);
    expect(offenders).toEqual([]);
  });

  it("keeps the allowlist exact: every entry still needs its exception", () => {
    const stale = Object.keys(ALLOWED).filter(
      stem => !files[stem] || gateCopies(files[stem]!) === 0,
    );
    expect(stale).toEqual([]);
  });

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
