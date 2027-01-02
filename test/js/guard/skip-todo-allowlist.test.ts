// Every skipped or todo test in test/js is a hole in the suite: it either waits
// on a capability or hides a deleted behavior. The per-file baseline below is
// the reviewed set; a new skip fails until it is justified here, and a removed
// one fails as stale so the baseline cannot quietly stop tightening.
import { walkFiles } from "./kit/sourceScan.js";
import { codeOnlyLiterals } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TEST_ROOT = resolve(ROOT, "test/js");

/** A skipped/todo declaration, or the conditional-describe idiom
 *  (`hasGc ? describe : describe.skip`). The prefix class keeps the same text
 *  inside a quoted string from reading as a call. */
const SKIP_RE =
  /(?:^|[\s;{}])(?:it|test|describe)\.(?:skipIf|skip|todo)\s*\(|(?:^|[\s;{}])describe\.skip\b|(?:^|[\s;{}])ctx\.skip\s*\(/g;

/** The reviewed baseline, one count per file. Update it in the same change as
 *  the skip it explains; a lower count is stale on purpose. */
const BASELINE: Record<string, number> = {
  "test/js/control/LayerControl/ui/listPanel/list.sync.test.ts": 1,
  "test/js/control/LayerControl/ui/style/fill.style.test.ts": 5,
  "test/js/control/LayerControl/ui/style/fillValue.mode.test.ts": 1,
  "test/js/control/LayerControl/ui/style/styleBag.test.ts": 4,
  "test/js/platform/dragSession.gc.test.ts": 1,
  "test/js/platform/dragSession.retire.test.ts": 1,
  // describe.skipIf(!BASH): the classify-diff cases only run where bash exists.
  "test/js/guard/toolchain-guard.test.ts": 1,
  "test/js/script/build/build.test.ts": 5,
  // ctx.skip( is a conditional skip at runtime; the host cannot time it.
  "test/js/perf/list.test.ts": 1,
  // ctx.skip( is a conditional skip at runtime; the host cannot time it.
  "test/js/perf/viewParser.bench.test.ts": 1,
  // ctx.skip( is a conditional skip at runtime; the host cannot time it.
  "test/js/perf/reorder.bench.test.ts": 1,
  // ctx.skip( is a conditional skip at runtime; the host cannot time it.
  "test/js/control/LayerControl/label/labelReplayPerf.test.ts": 1,
};

/** `file:line` for every skip/todo site in one source text. */
const sitesInSource = (rel: string, src: string): string[] => {
  const out: string[] = [];
  codeOnlyLiterals(src)
    .split("\n")
    .forEach((line, index) => {
      for (const _ of line.matchAll(SKIP_RE)) out.push(`${rel}:${index + 1}`);
    });
  return out;
};

/** `file:line` for every skip/todo site in the given test files. */
const skipSites = (files: string[], root = ROOT): string[] =>
  files.flatMap(file => {
    const rel = relative(root, file).replace(/\\/g, "/");
    return sitesInSource(rel, readFileSync(file, "utf8"));
  });

/** All baseline problems: a file over its count (new skip) or under it (stale). */
const violations = (sites: string[], baseline: Record<string, number>): string[] => {
  const counts = new Map<string, number>();
  for (const site of sites) {
    const file = site.slice(0, site.lastIndexOf(":"));
    counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  const problems: string[] = [];
  for (const [file, n] of counts) {
    const allowed = baseline[file] ?? 0;
    if (n > allowed) {
      problems.push(
        `${file}: ${n} skip/todo site(s), baseline ${allowed} - review the reason and update the baseline`,
      );
    }
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const n = counts.get(file) ?? 0;
    if (n < allowed) {
      problems.push(
        `${file}: stale baseline ${allowed} > ${n} - lower or delete the entry`,
      );
    }
  }
  return problems;
};

describe("skip/todo baseline", () => {
  it("keeps every skip and todo test on the reviewed baseline", () => {
    const files = [...walkFiles(TEST_ROOT, { extensions: [".test.ts"] })];
    // Guard the scanner itself: an empty walk would make the baseline vacuous.
    expect(files.length).toBeGreaterThan(300);
    expect(violations(skipSites(files), BASELINE)).toEqual([]);
  });

  it("teeth: a skip-shaped line inside a template literal is not a site", () => {
    // A multi-line template whose line starts with `it.skip(` has no prefix
    // character for SKIP_RE's boundary class to reject, so a comment-only
    // strip counts it. Blanking the literal keeps the real call and drops it.
    expect(
      sitesInSource("probe.test.ts", 'const doc = `\nit.skip("example");\n`;\n'),
    ).toEqual([]);
    expect(sitesInSource("probe.test.ts", 'it.skip("real");\n')).toEqual([
      "probe.test.ts:1",
    ]);
  });

  it("teeth: a skip-shaped call inside a comment is not a site", () => {
    // Comments are blanked before the scan: a commented-out example must not
    // be counted as a real skip/todo declaration, while the real call beside
    // it still is.
    expect(
      sitesInSource(
        "probe.test.ts",
        '// it.skip("example");\n/* it.todo("example"); */\n',
      ),
    ).toEqual([]);
    expect(
      sitesInSource("probe.test.ts", 'it.skip("real");\n// it.skip("example");\n'),
    ).toEqual(["probe.test.ts:1"]);
  });

  it("has teeth: a new, a stale and an exact count are distinguished", () => {
    expect(violations(["a.test.ts:1"], {})).not.toEqual([]);
    expect(violations(["a.test.ts:1", "a.test.ts:2"], { "a.test.ts": 1 })).not.toEqual(
      [],
    );
    expect(violations(["a.test.ts:1"], { "a.test.ts": 2 })).not.toEqual([]);
    expect(violations(["a.test.ts:1"], { "a.test.ts": 1 })).toEqual([]);
  });
});
