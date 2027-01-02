#!/usr/bin/env node
// script/check/test-size — test files stay under the size cap, so a module's suite cannot become a dumping ground
/**
 * Gate: every JS test file stays at or under the 1200-line threshold.
 *
 * A mirror file is not a dumping ground. Measured when this landed, 37 files
 * exceeded 1200 lines and 5 exceeded 3000 (`control/LayerControl/controller.test.ts`
 * at 9.6k, `ui/style/fill.test.ts` at 8.5k for a 526-code-line module — a 16×
 * ratio). A test file several times its module is not covering more, it is
 * hiding fixtures and repeating setup.
 *
 * The cap is a burn-down list, not a permanent exemption: OVERSIZED below lists
 * today's offenders, each entry naming the split card that removes it. A split
 * deletes its entry in the same PR, and the guard enforces that instead of
 * trusting it: a stale entry — the file is gone, or it has fallen to or under
 * the cap — fails the gate and asks for the line to be deleted. That is the
 * same semantics script/check/python_test_layout.py already ships, and the
 * opposite of "an allowlist that only ever grows".
 *
 * Both allowlists are burn-down lists: every reason names the GitHub split
 * card (`#<issue>`) that removes its entry, and a cardless reason fails the
 * gate. The card is checked for format only; whether it exists and owns the
 * split is an owner-review boundary.
 *
 * Usage:
 *   node script/check/test-size.mjs [--list]
 *
 * With --list it prints the burn-down view: entries still owed a split, then
 * the stale rows. --list is report-only for a clean tree, but it still exits 1
 * when a stale entry exists, so a copy of the view in CI cannot hide one.
 * Without --list, exit 1 lists every stale entry and every unlisted offender;
 * exit 0 otherwise.
 */
import { isEntry, parseArgs } from "../arg-parser.mjs";
import { BUDGETS } from "../budget.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { collectSources } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";

const LIST_SPEC = {
  list: { type: "bool", desc: "Print the burn-down allowlist instead of checking" },
};

/** Root of the checkout, resolved at use: importing this module must not probe
 *  the filesystem. */
const repoRootPath = () => repoRoot(import.meta.url);
const testRoot = () => path.join(repoRootPath(), "test", "js");

/** The documented threshold. It does not move to fit the code. */
const TEST_LIMIT = BUDGETS.testSize.testLines;

/** Support files (everything under test/js that is not a *.test.ts) get their
 *  own, smaller cap: a fixture or helper is shared setup, not a suite, and one
 *  past half a suite is hiding a test's worth of logic. */
const SUPPORT_LIMIT = BUDGETS.testSize.supportLines;

/** Today's oversized support files. Burn-down like OVERSIZED: an entry whose
 *  file is gone or has fallen to/under the cap is stale and fails the gate. */
const SUPPORT_OVERSIZED = {
  "control/LayerControl/ui/fixture.ts": "fixture-heavy support; split pending — #2701",
  "guard/kit/invariantRegistry.ts":
    "registry tables by aspect; split pending — #2701 (owner registry added two rows)",
  "ui/listbox/listbox.fixture.ts": "fixture-heavy support; split pending — #2701",
  "control/LayerControl/ui/style/fill.fixture.ts":
    "fixture-heavy support; split pending — #2701",
};

/** Today's oversized files, keyed repo-relative under test/js/. Each entry names
 *  the split card that removes it. A split deletes its entry in the same PR.
 *  @type {Record<string, string>} */
const OVERSIZED = {
  "control/LayerControl/persistence/index.test.ts":
    "split pending — #2700 (blocked by #1284)",
  "control/LayerControl/label/index.test.ts":
    "split pending — #2700 (blocked by #1284)",
  "control/LayerControl/ui/listPanel/visibility.test.ts":
    "split pending — #2700 (blocked by #1284)",
  "script/build/bundle-size-check.test.ts":
    "split pending (build-gate fixture-heavy) — #2325",
  "ui/scheme/schemePicker.test.ts": "split pending — #2325",
  "control/LayerControl/ui/style/icon.test.ts":
    "split pending — #2700 (blocked by #1284)",
  "control/SearchControl/logic/search.test.ts": "split pending — #2325",
  "control/HeatmapControl/ui/index.test.ts": "split pending — #2325",
  "control/LayerControl/ui/listPanel/keyboard.test.ts":
    "split pending — #2700 (blocked by #1284)",
  "ui/listbox/dropdown.test.ts": "split pending — #2325",
  "guard/import-boundary.test.ts":
    "split pending (guard aspects: alias matrix vs tier rules) — #2325",
  "control/LayerControl/ui/style/styleBag.test.ts":
    "split pending — #2700 (blocked by #1284)",
};

/** A burn-down entry must name the real GitHub split card: a reason without
 *  `#<number>` is an exemption nobody can audit. Both OVERSIZED and
 *  SUPPORT_OVERSIZED are constrained.
 *
 *  This checks the FORMAT only: the guard is offline, so `#0`, a merged
 *  unrelated PR or an internal number all match. Whether the card exists and
 *  owns the split is an owner-review boundary, not something this script can
 *  decide. Reason prose after the number is free-form: "alias matrix" is not a
 *  card reference and needs no `#`. */
const CARD_RE = /#\d+/;

/**
 * OVERSIZED entries whose reason names no real split card, in entry order.
 * @param {Record<string, string>} [oversized]
 * @returns {string[]}
 */
const entriesWithoutCard = (oversized = OVERSIZED) =>
  Object.entries(oversized)
    .filter(([, reason]) => !CARD_RE.test(reason))
    .map(([stem]) => stem);

/**
 * SUPPORT_OVERSIZED entries whose reason names no real split card, in entry
 * order.
 * @param {Record<string, string>} [supportOversized]
 * @returns {string[]}
 */
const supportEntriesWithoutCard = (supportOversized = SUPPORT_OVERSIZED) =>
  Object.entries(supportOversized)
    .filter(([, reason]) => !CARD_RE.test(reason))
    .map(([stem]) => stem);

/** Line count of a file (raw lines, matching how the cap is measured). */
const lineCount = file => fs.readFileSync(file, "utf8").split(/\r?\n/).length;

/** The repo-relative test/js/ path of a file, for allowlist lookup.
 *
 *  Resolved first, the way python_test_layout.py uses
 *  `Path.resolve().relative_to()`: the walk hands absolute paths, a synthetic
 *  test hands a repo-relative one, and either may carry `.`/`..` segments
 *  (nothing in the walk is a symlink — readdirSync does not descend into one).
 *  A path outside test/js/ falls back to the marker: one that merely CONTAINS
 *  `test/js/` is still cut at it (historical behavior, pinned by a test),
 *  while one without the marker keeps its own key. */
const relUnderTestJs = file => {
  const resolved = path.resolve(repoRootPath(), file);
  const fromRoot = path.relative(testRoot(), resolved);
  if (fromRoot && !fromRoot.startsWith("..") && !path.isAbsolute(fromRoot)) {
    return fromRoot.split(path.sep).join("/");
  }
  const slashed = file.split(path.sep).join("/");
  const marker = "test/js/";
  const at = slashed.lastIndexOf(marker);
  // The suffix may still carry `..` segments; collapse them the way the
  // resolve above would have, so both spellings reach the same allowlist key.
  return at >= 0 ? path.posix.normalize(slashed.slice(at + marker.length)) : slashed;
};

/**
 * The files over TEST_LIMIT that the allowlist does not already cover, in path order.
 * Pure over the injected (file, lineCount) pairs so the teeth test can feed a
 * synthetic tree.
 *
 * @param {{ file: string, lines: number }[]} entries
 * @param {Record<string, string>} [oversized] repo-relative path -> split reason
 */
const checkSize = (entries, oversized = OVERSIZED) =>
  entries
    .filter(
      ({ file, lines }) => lines > TEST_LIMIT && !(relUnderTestJs(file) in oversized),
    )
    .map(({ file, lines }) => ({
      file: relUnderTestJs(file),
      lines,
    }));

/** Walk test/js for every .test.ts file with its line count. */
const listSupportFiles = () => {
  return collectSources(testRoot(), { suffixes: [".ts"] })
    .filter(file => !file.endsWith(".test.ts"))
    .map(file => ({ file, lines: lineCount(file) }));
};

const listTestFiles = () => {
  return collectSources(testRoot(), { suffixes: [".ts"] })
    .filter(file => file.endsWith(".test.ts"))
    .map(file => ({ file, lines: lineCount(file) }));
};

/** The allowlist entries still present on disk (the burn-down view). The keys
 *  already carry the `.test.ts` suffix, so they are joined as-is. */
/**
 * Support files over SUPPORT_LIMIT that the allowlist does not cover.
 * @param {{ file: string, lines: number }[]} entries
 * @param {Record<string, string>} [oversized]
 */
const checkSupportSize = (entries, oversized = SUPPORT_OVERSIZED) =>
  entries
    .filter(
      ({ file, lines }) =>
        lines > SUPPORT_LIMIT && !(relUnderTestJs(file) in oversized),
    )
    .map(({ file, lines }) => ({ file: relUnderTestJs(file), lines }));

/** The allowlist entries still present on disk (the burn-down view). The keys
 *  already carry the `.test.ts` suffix, so they are joined as-is. */
const remainingSupportAllowlist = (supportOversized = SUPPORT_OVERSIZED) =>
  Object.keys(supportOversized).filter(stem =>
    fs.existsSync(path.join(testRoot(), stem)),
  );

const remainingAllowlist = () =>
  Object.keys(OVERSIZED).filter(stem => fs.existsSync(path.join(testRoot(), stem)));

/**
 * The allowlist entries that no longer owe a split: the file is gone, or it has
 * fallen to or under TEST_LIMIT. Each row says why and what to do, so the message is
 * the fix rather than a number.
 *
 * Pure over the injected tree (the same (file, lines) pairs checkSize takes),
 * so a shrunk file can be simulated without writing one — but the CLI always
 * passes the real walk, where a file missing from it is missing from disk.
 *
 * @param {{ file: string, lines: number }[]} [entries]
 * @param {Record<string, string>} [oversized]
 * @returns {{ stem: string, lines: number | null, reason: string }[]}
 */
const staleEntries = (entries, oversized, limit) => {
  const counted = new Map(
    entries.map(entry => [relUnderTestJs(entry.file), entry.lines]),
  );
  const stale = [];
  for (const stem of Object.keys(oversized)) {
    const lines = counted.get(stem);
    if (lines === undefined) {
      stale.push({
        stem,
        lines: null,
        reason: "file is gone — delete this allowlist entry",
      });
    } else if (lines <= limit) {
      stale.push({
        stem,
        lines,
        reason: `now ${lines} lines, at or under the ${limit}-line cap — delete this allowlist entry`,
      });
    }
  }
  return stale;
};

/** Stale entries of the *.test.ts allowlist (see staleEntries). */
const staleAllowlist = (entries = listTestFiles(), oversized = OVERSIZED) =>
  staleEntries(entries, oversized, TEST_LIMIT);

/** Stale entries of the support-file allowlist. */
/**
 * Stale entries of the support allowlist.
 * @param {{ file: string, lines: number }[]} [entries]
 * @param {Record<string, string>} [oversized]
 */
const staleSupportAllowlist = (
  entries = listSupportFiles(),
  oversized = SUPPORT_OVERSIZED,
) => staleEntries(entries, oversized, SUPPORT_LIMIT);

/**
 * The CLI body. `entries` is injectable so the reporting branches can be
 * exercised without an oversized file on disk.
 *
 * @param {{ file: string, lines: number }[]} [entries]
 * @param {string[]} [argv] the full process.argv vector; flags start after slice(2)
 * @param {{ file: string, lines: number }[]} [supportEntries]
 * @param {Record<string, string>} [oversized]
 * @param {Record<string, string>} [supportOversized]
 */
const main = (
  entries = listTestFiles(),
  argv = process.argv,
  supportEntries = listSupportFiles(),
  oversized = OVERSIZED,
  supportOversized = SUPPORT_OVERSIZED,
) => {
  const stale = staleAllowlist(entries, oversized);
  const supportStale = staleSupportAllowlist(supportEntries, supportOversized);
  const supportBad = checkSupportSize(supportEntries, supportOversized);
  const cardless = entriesWithoutCard(oversized);
  const cardlessSupport = supportEntriesWithoutCard(supportOversized);
  if (parseArgs(argv.slice(2), LIST_SPEC).list) {
    // One bucket per entry: a file that is on disk but stale is NOT still owed
    // a split, so the two counts never overlap (entries = owed + stale).
    const staleStems = new Set(stale.map(({ stem }) => stem));
    // Presence comes from the injected tree, not the disk, so an injected
    // allowlist stays internally consistent (entries = owed + stale).
    const present = new Set(entries.map(entry => relUnderTestJs(entry.file)));
    const owed = Object.keys(oversized).filter(
      stem => present.has(stem) && !staleStems.has(stem),
    );
    console.log(
      `allowlist: ${Object.keys(oversized).length} entries, ${owed.length} still owe a split, ${stale.length} stale`,
    );
    owed.forEach(stem => console.log(`  ${stem} — ${oversized[stem]}`));
    cardless.forEach(stem =>
      console.log(`  ${stem} — reason names no split card (#<issue>)`),
    );
    stale.forEach(({ stem, reason }) => console.log(`  STALE ${stem} — ${reason}`));
    const supportStaleStems = new Set(supportStale.map(({ stem }) => stem));
    const supportOwed = remainingSupportAllowlist(supportOversized).filter(
      stem => !supportStaleStems.has(stem),
    );
    console.log(
      `support allowlist: ${Object.keys(supportOversized).length} entries, ${supportOwed.length} still over, ${supportStale.length} stale`,
    );
    supportOwed.forEach(stem =>
      console.log(`support ${stem} — ${supportOversized[stem]}`),
    );
    cardlessSupport.forEach(stem =>
      console.log(`  support ${stem} — reason names no split card (#<issue>)`),
    );
    supportStale.forEach(({ stem, reason }) =>
      console.log(`STALE support ${stem} — ${reason}`),
    );
    return stale.length > 0 ||
      supportStale.length > 0 ||
      cardless.length > 0 ||
      cardlessSupport.length > 0
      ? 1
      : 0;
  }
  for (const { stem, reason } of stale) {
    console.log(`${stem}: stale allowlist entry — ${reason}`);
  }
  for (const stem of cardless) {
    console.log(`${stem}: allowlist reason names no split card (#<issue>)`);
  }
  for (const stem of cardlessSupport) {
    console.log(`support ${stem}: allowlist reason names no split card (#<issue>)`);
  }
  const bad = checkSize(entries, oversized);
  for (const { file, lines } of bad) {
    console.log(
      `${file}: ${lines} lines (limit ${TEST_LIMIT}); split by aspect or add an allowlist entry naming its split card`,
    );
  }
  for (const { stem, reason } of supportStale) {
    console.log(`support ${stem}: stale allowlist entry — ${reason}`);
  }
  for (const { file, lines } of supportBad) {
    console.log(
      `support ${file}: ${lines} lines (limit ${SUPPORT_LIMIT}); split by aspect or add an allowlist entry`,
    );
  }
  return stale.length > 0 ||
    bad.length > 0 ||
    supportStale.length > 0 ||
    supportBad.length > 0 ||
    cardless.length > 0 ||
    cardlessSupport.length > 0
    ? 1
    : 0;
};

// unreachable: the CLI entry runs only when Node executes this file directly;
// every branch inside main() is already driven through its injectable args.
/* v8 ignore next 2 */
if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main();
}

export {
  TEST_LIMIT,
  SUPPORT_LIMIT,
  SUPPORT_OVERSIZED,
  checkSize,
  checkSupportSize,
  entriesWithoutCard,
  listSupportFiles,
  listTestFiles,
  main,
  remainingAllowlist,
  remainingSupportAllowlist,
  staleAllowlist,
  staleSupportAllowlist,
  supportEntriesWithoutCard,
};
