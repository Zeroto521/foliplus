// test/js/guard/heatmap-starting-selection — the Heatmap starting selection
// is one-shot and the empty-source hint has one decision point.
//
// Two regressions hid here before: Reset reopened the one-shot guard, so the
// rebuild after Clear re-selected the only (or declared) layer and Clear looked
// dead; and the empty-state hint was chosen from "no drawable layer", which
// claimed no point layer existed even when LayerControl had them all hidden.
// This guard pins the two structural facts that make those bugs impossible to
// reintroduce silently: the reset module never writes the guard, and only
// ui/scan.ts spells the hint keys.
import { repoPath } from "#test/path.js";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = "foliplus/js/control/HeatmapControl";
const STATE = `${ROOT}/manager/state.ts`;
const SCAN_UI = `${ROOT}/ui/scan.ts`;
const HINT_KEYS = ["no_layer", "no_visible_layer", "no_layercontrol"];

const read = (rel: string): string => readFileSync(repoPath(rel), "utf8");

const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => m.replace(/[^\r\n]/g, " "));

const walk = (dir: string, out: string[]): string[] => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full.replace(/\\/g, "/"));
  }
  return out;
};

const heatmapSources = (): string[] =>
  walk(repoPath(ROOT), []).map(full => full.slice(full.indexOf(ROOT)));

/** Files (repo-relative) that spell a hint key as a string literal. */
const hintOwners = (sources: ReadonlyMap<string, string>): string[] =>
  [...sources.entries()]
    .filter(([, src]) => {
      const code = stripComments(src);
      return HINT_KEYS.some(key => new RegExp(`"${key}"`).test(code));
    })
    .map(([rel]) => rel);

const hasGuardWrite = (code: string): boolean => /hasScanned\s*=[^=]/.test(code);

describe("heatmap starting selection stays one-shot", () => {
  it("Reset never writes the one-shot guard", () => {
    expect(hasGuardWrite(stripComments(read(STATE)))).toBe(false);
  });

  it("the empty-source hint is decided in exactly one module", () => {
    const sources = new Map(heatmapSources().map(rel => [rel, read(rel)]));
    expect(hintOwners(sources)).toEqual([SCAN_UI]);
  });

  it("detects a reopened guard (negative control)", () => {
    // 判死: the pre-fix reset line must be caught even when the rest of the
    // module looks clean.
    const code = `${stripComments(read(STATE))}\nm.hasScanned = false;\n`;
    expect(hasGuardWrite(code)).toBe(true);
  });

  it("detects a second hint decision site (negative control)", () => {
    const sources = new Map([
      [SCAN_UI, read(SCAN_UI)],
      ["foliplus/js/control/HeatmapControl/ui/probe.ts", 'T("no_layer")'],
    ]);
    expect(hintOwners(sources)).toEqual([
      SCAN_UI,
      "foliplus/js/control/HeatmapControl/ui/probe.ts",
    ]);
  });
});
