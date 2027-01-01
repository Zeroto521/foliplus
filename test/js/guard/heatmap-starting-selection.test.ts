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
//
// The empty-source hint has EXACTLY two keys and no fourth: the cause is one
// boolean (`!layerApi.isLayerControlMounted`), which partitions the empty
// state into "no LayerControl mounted" (`no_layercontrol`) and "mounted but
// no point layer" (`no_layer`). A third cause — and thus a third/fourth key —
// would need a second independent decision axis, which the scan does not
// have; hidden layers are explicitly NOT a cause (Heatmap selects its own
// source). The HINT_KEYS allowlist is pinned to the keys the scan actually
// spells (test below), so a new key added to scan.ts without a deliberate
// allowlist update turns this guard red.
import { repoPath } from "#test/path.js";
import { maskComments, walkFiles } from "./kit/sourceScan.js";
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
      const code = maskComments(src);
      return HINT_KEYS.some(key => new RegExp(`"${key}"`).test(code));
    })
    .map(([rel]) => rel);

/** The hint keys spelled in a file's `hint.set(...)` call. The hint is always
 *  emitted through `map.foliplus.hint.set`, so this is the one place a new
 *  empty-source key can appear; extracting it keeps the guard's HINT_KEYS
 *  allowlist honest against the code. */
const hintKeysOf = (src: string): string[] => {
  const keys = new Set<string>();
  for (const m of maskComments(src).matchAll(
    /hint\.set\([\s\S]*?\.translate\(([^)]*)\)/g,
  )) {
    for (const q of m[1].matchAll(/"([a-z][a-z0-9_]*)"/g)) keys.add(q[1]);
  }
  return [...keys].sort();
};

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
      hasGuardReopen(maskComments(read(rel))),
    );
    expect(reopenOwners).toEqual([`${ROOT}/manager/core.ts`]);
    // core.ts owns exactly one reopen — the init() reset — so a second one
    // (a Reset path added beside it) turns this count red.
    const coreSrc = maskComments(read(`${ROOT}/manager/core.ts`));
    expect(coreSrc.match(/hasScanned\s*=\s*false/g) ?? []).toHaveLength(1);
  });

  it("the empty-source hint is decided in exactly one module", () => {
    const sources = new Map(heatmapSources().map(rel => [rel, read(rel)]));
    expect(hintOwners(sources)).toEqual([SCAN_UI]);
  });

  it("the empty-source hint is exactly the two causes (no fourth key)", () => {
    // Pinning HINT_KEYS against the keys the scan actually spells: the empty
    // state is one boolean (is LayerControl mounted), so two keys are all
    // there can be. A third key would appear in scan.ts's `hint.set` call
    // first, and this assertion turns red until the allowlist and the comment
    // above are updated to name the new decision axis.
    expect(hintKeysOf(read(SCAN_UI))).toEqual([...HINT_KEYS].sort());
  });

  it("spells hint.set only where the empty-source hint is decided", () => {
    // A new module that emits a hint key outside ui/scan.ts is a second
    // decision point even when it names a key HINT_KEYS does not list.
    const owners = heatmapSources().filter(rel =>
      /hint\.set\(/.test(maskComments(read(rel))),
    );
    expect(owners).toEqual([SCAN_UI]);
  });

  it("detects a reopened guard (negative control)", () => {
    // RED proof: the pre-fix reset line must be caught even when the rest of the
    // module looks clean.
    const code = `${maskComments(read(STATE))}\nm.state.hasScanned = false;\n`;
    expect(hasGuardReopen(code)).toBe(true);
  });

  it("detects a guard reopen outside the init reset (negative control)", () => {
    // RED proof: a Reset path in core.ts that reopens the guard turns the
    // one-reopen count red, so the test above does not let one slip in.
    const coreSrc = `${maskComments(read(`${ROOT}/manager/core.ts`))}\n  reset() { this.state.hasScanned = false; }\n`;
    expect(coreSrc.match(/hasScanned\s*=\s*false/g) ?? []).toHaveLength(2);
  });

  it("detects a second hint decision site (negative control)", () => {
    const sources = new Map([
      [SCAN_UI, read(SCAN_UI)],
      ["foliplus/js/control/HeatmapControl/ui/probe.ts", 'translate("no_layer")'],
    ]);
    expect(hintOwners(sources)).toEqual([
      SCAN_UI,
      "foliplus/js/control/HeatmapControl/ui/probe.ts",
    ]);
  });
});
