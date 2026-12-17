// test/js/guard/platform-teardown - platform teardown runs through finalize.
//
// A teardown is a list of things that must ALL happen. Hand-written loops
// (forEach(fn => fn()), for..of fn()) stop at the first throw, so one dead
// listener leaves the rest bound. platform/finalize owns the isolated shape;
// this guard keeps a second one from reappearing.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PLATFORM = join(ROOT, "foliplus/js/platform");

/** Hand-written teardown shapes: invoking a callback collection item by item
 *  with no isolation. finalize is the one owner of this shape. Matched over the
 *  whole comment-stripped source (whitespace runs may span lines) so a block
 *  body, a wrapped for..of, an awaited call and an optional call all count. */
const HAND_WRITTEN: readonly RegExp[] = [
  /\.forEach\(\s*([A-Za-z_$][\w$]*)\s*=>\s*\{?\s*\1\s*\(\s*\)\s*;?\s*\}?\s*\)/,
  /for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s*[\s\S]*?\)\s*\{?\s*(?:await\s+)?\1\s*(?:\?\.)?\(\s*\)\s*;?\s*\}?/,
];

/** Files whose teardown is review-exempt until the cited batch lands. */
const ALLOW: readonly { file: string; reason: string }[] = [];

/** Hits in one source, with the line of the match start. */
const matchTeardown = (file: string, src: string): string[] => {
  const code = codeOnly(src).replace(/[ \t]+/g, " ");
  const hits: string[] = [];
  for (const pattern of HAND_WRITTEN) {
    for (const match of code.matchAll(new RegExp(pattern.source, "g"))) {
      const line = code.slice(0, match.index).split(/\r?\n/).length;
      hits.push(`${file}:${line}: hand-written teardown; use finalize`);
    }
  }
  return hits;
};

/** Hits across sources; the allowlist is applied only where a caller asks for
 *  it, so the stale check can never be blinded by its own allowlist. */
const hitsOf = (
  sources: Readonly<Record<string, string>>,
  allow: readonly { file: string; reason: string }[] = [],
): string[] => {
  const hits: string[] = [];
  for (const [file, src] of Object.entries(sources)) {
    if (allow.some(entry => entry.file === file)) continue;
    hits.push(...matchTeardown(file, src));
  }
  return hits;
};

/** Allowlist rows with no matching hit: a landed batch must delete its row. */
const staleAllowances = (
  sources: Readonly<Record<string, string>>,
  allow: readonly { file: string; reason: string }[],
): string[] =>
  allow
    .filter(
      entry => hitsOf({ [entry.file]: sources[entry.file] ?? "" }, []).length === 0,
    )
    .map(entry => `${entry.file}: stale allowlist entry`);

const platformSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(PLATFORM, { extensions: [".ts"] })) {
    out[relative(ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

describe("platform teardown", () => {
  it("uses finalize instead of a hand-written cleanup loop", () => {
    const sources = platformSources();
    expect(Object.keys(sources).length).toBeGreaterThan(20); // anti-vacuous
    expect(hitsOf(sources, ALLOW)).toEqual([]);
  });

  it("keeps floating.release on finalize (positive pin)", () => {
    const src = platformSources()["foliplus/js/platform/floating.ts"];
    expect(src).toBeDefined();
    expect(src).toMatch(/finalize\(/);
  });

  it("turns RED on every hand-written loop spelling and green on finalize", () => {
    const probe = (src: string): number =>
      hitsOf({ "foliplus/js/platform/probe.ts": src }).length;
    for (const src of [
      "const cleanups = []; cleanups.forEach(fn => fn());",
      "cleanups.forEach(fn => { fn(); });",
      "for (const fn of cleanups) fn();",
      "for (const fn of cleanups) { fn(); }",
      "for (const fn of cleanups) { await fn(); }",
      "for (const fn of cleanups) fn?.();",
      "for (\n  const fn\n  of cleanups.filter(Boolean)\n) {\n  fn();\n}",
    ]) {
      expect(probe(src), src).toBe(1);
    }
    expect(probe('finalize([["a", () => {}]]);')).toBe(0);
    // A comment naming the shape is not code.
    expect(probe("// cleanups.forEach(fn => fn());")).toBe(0);
  });

  it("keeps every allowlist entry live (stale is RED)", () => {
    const sources = platformSources();
    expect(staleAllowances(sources, ALLOW)).toEqual([]);
    // A real allowance hides its file from the scan but never from the stale
    // check: the entry stays live while its file still has a hit.
    const probe = { "foliplus/js/platform/probe.ts": "cleanups.forEach(fn => fn());" };
    const allow = [{ file: "foliplus/js/platform/probe.ts", reason: "reviewed" }];
    expect(hitsOf(probe, allow)).toEqual([]);
    expect(staleAllowances(probe, allow)).toEqual([]);
    expect(
      staleAllowances(sources, [
        { file: "foliplus/js/platform/ghost.ts", reason: "no such teardown" },
      ]),
    ).toEqual(["foliplus/js/platform/ghost.ts: stale allowlist entry"]);
  });
});
