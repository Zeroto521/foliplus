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
 *  with no isolation. finalize is the one owner of this shape. */
const HAND_WRITTEN: readonly RegExp[] = [
  /\.forEach\(\s*([A-Za-z_$][\w$]*)\s*=>\s*\1\s*\(\s*\)\s*\)/,
  /for \(const ([A-Za-z_$][\w$]*) of [A-Za-z_$][\w$.]*\) \1\(\);/,
];

/** Files whose teardown is review-exempt until the cited batch lands. */
const ALLOW: readonly { file: string; reason: string }[] = [];

const hitsOf = (sources: Readonly<Record<string, string>>): string[] => {
  const hits: string[] = [];
  for (const [file, src] of Object.entries(sources)) {
    if (ALLOW.some(entry => entry.file === file)) continue;
    codeOnly(src)
      .split(/\r?\n/)
      .forEach((line, index) => {
        if (HAND_WRITTEN.some(pattern => pattern.test(line))) {
          hits.push(`${file}:${index + 1}: hand-written teardown; use finalize`);
        }
      });
  }
  return hits;
};

/** Allowlist rows with no matching hit: a landed batch must delete its row. */
const staleAllowances = (
  sources: Readonly<Record<string, string>>,
  allow: readonly { file: string; reason: string }[],
): string[] =>
  allow
    .filter(entry => hitsOf({ [entry.file]: sources[entry.file] ?? "" }).length === 0)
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
    expect(hitsOf(sources)).toEqual([]);
  });

  it("keeps floating.release on finalize (positive pin)", () => {
    const src = platformSources()["foliplus/js/platform/floating.ts"];
    expect(src).toBeDefined();
    expect(src).toMatch(/finalize\(/);
  });

  it("turns RED on a hand-written loop and green on finalize", () => {
    const probe = "const cleanups = []; cleanups.forEach(fn => fn());";
    expect(hitsOf({ "foliplus/js/platform/probe.ts": probe })).toHaveLength(1);
    expect(
      hitsOf({ "foliplus/js/platform/probe.ts": 'finalize([["a", () => {}]]);' }),
    ).toEqual([]);
    // The second shape is a for..of call, not only the arrow forEach.
    expect(
      hitsOf({ "foliplus/js/platform/probe.ts": "for (const fn of cleanups) fn();" }),
    ).toHaveLength(1);
    // A comment naming the shape is not code.
    expect(
      hitsOf({ "foliplus/js/platform/probe.ts": "// cleanups.forEach(fn => fn());" }),
    ).toEqual([]);
  });

  it("keeps every allowlist entry live (stale is RED)", () => {
    const sources = platformSources();
    expect(staleAllowances(sources, ALLOW)).toEqual([]);
    expect(
      staleAllowances(sources, [
        { file: "foliplus/js/platform/ghost.ts", reason: "no such teardown" },
      ]),
    ).toEqual(["foliplus/js/platform/ghost.ts: stale allowlist entry"]);
  });
});
