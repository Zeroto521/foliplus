// test/js/guard/heatmap-starting-selection — the Heatmap starting selection
// is one-shot and the empty-source hint has one decision point.
//
// Two regressions hid here before: Reset reopened the one-shot guard, so the
// rebuild after Clear re-selected the only (or declared) layer and Clear looked
// dead; and the empty-state hint was chosen from "no drawable layer", which
// claimed no point layer existed even when LayerControl had them all hidden.
// This guard pins the two structural facts that make those bugs impossible to
// reintroduce silently: no module reopens the one-shot guard (the only
// `hasScanned = false` write in the whole Heatmap tree is the init() reset in
// manager/core.ts), and only ui/scan.ts spells the hint keys.
import { repoPath } from "#test/path.js";
import { stripComments, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import "node:path";
import { describe, expect, it } from "vitest";

const ROOT = "foliplus/js/control/HeatmapControl";
const STATE = `${ROOT}/manager/state.ts`;
const SCAN_UI = `${ROOT}/ui/scan.ts`;
const HINT_KEYS = ["no_layer", "no_layercontrol"];

const read = (rel: string): string => readFileSync(repoPath(rel), "utf8");

const heatmapSources = (): string[] =>
  [...walkFiles(repoPath(ROOT), { extensions: [".ts"] })]
    .map(full => full.replace(/\\/g, "/"))
    .map(full => full.slice(full.indexOf(ROOT)));

/** Files (repo-relative) that spell a hint key as a string literal. */
const hintOwners = (sources: ReadonlyMap<string, string>): string[] =>
  [...sources.entries()]
    .filter(([, src]) => {
      const code = stripComments(src);
      return HINT_KEYS.some(key => new RegExp(`"${key}"`).test(code));
    })
    .map(([rel]) => rel);

/** A one-shot-guard reopen: `hasScanned` set back to `false`. Only the
 *  `init()` reset in `manager/core.ts` may do this; a Reset path (any file)
 *  that reopens the guard re-selects a layer after Clear and is a regression. */
const hasGuardReopen = (code: string): boolean => /hasScanned\s*=\s*false/.test(code);

describe("heatmap starting selection stays one-shot", () => {
  it("Reset never writes the one-shot guard", () => {
    // The whole Heatmap tree, not just manager/state.ts: a Reset reopen in
    // manager/core.ts (or any new file) must be caught, not just a write in
    // the state module.
    const reopenOwners = heatmapSources().filter(rel =>
      hasGuardReopen(stripComments(read(rel))),
    );
    expect(reopenOwners).toEqual([`${ROOT}/manager/core.ts`]);
    // core.ts owns exactly one reopen — the init() reset — so a second one
    // (a Reset path added beside it) turns this count red.
    const coreSrc = stripComments(read(`${ROOT}/manager/core.ts`));
    expect(coreSrc.match(/hasScanned\s*=\s*false/g) ?? []).toHaveLength(1);
  });

  it("the empty-source hint is decided in exactly one module", () => {
    const sources = new Map(heatmapSources().map(rel => [rel, read(rel)]));
    expect(hintOwners(sources)).toEqual([SCAN_UI]);
  });

  it("detects a reopened guard (negative control)", () => {
    // 判死: the pre-fix reset line must be caught even when the rest of the
    // module looks clean.
    const code = `${stripComments(read(STATE))}\nm.state.hasScanned = false;\n`;
    expect(hasGuardReopen(code)).toBe(true);
  });

  it("detects a guard reopen outside the init reset (negative control)", () => {
    // 判死: a Reset path in core.ts that reopens the guard turns the
    // one-reopen count red, so the test above does not let one slip in.
    const coreSrc = `${stripComments(read(`${ROOT}/manager/core.ts`))}\n  reset() { this.state.hasScanned = false; }\n`;
    expect(coreSrc.match(/hasScanned\s*=\s*false/g) ?? []).toHaveLength(2);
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
