#!/usr/bin/env node
// script/build/bundle-fuse — an absolute brotli ceiling per artifact, so bloat a baseline diff would miss still fails
/**
 * Bundle fuse — an absolute size ceiling over each dist artifact's brotli
 * size. Where `bundle-size-check` judges growth against a captured baseline,
 * the fuse judges each bundle against a fixed cap, so it fires on bloat that
 * a baseline diff would miss (a new bundle, a large inline of a shared
 * module, a duplicated copy of logic).
 *
 * Both gates read brotli bytes off the minified build, so the report has
 * one unit and comments never count.
 *
 * The cap per artifact is a fixed number, not `2 * measured` — an absolute
 * ceiling has to move only when a human reviews the change. If the cap
 * were derived from the current measured size, the fuse would never fire
 * on exactly the "accidental inline" cases it exists to catch.
 *
 * The caps below are each `2 * <measured brotli size>`, rounded up to the
 * nearest 5 KB. The CAP VALUES are the reviewed ceilings and only move when a
 * human raises them; the trailing `// measured N` comment on each line is
 * refreshed to the current minified build so a reader can see how much
 * headroom is left. They are the numbers you should be raising — one at a
 * time, with a review note — when they trip.
 *
 * Usage:
 *   node script/build/bundle-fuse.mjs                       # print table, exit 0
 *   node script/build/bundle-fuse.mjs --root=<path> ...     # read <path>/foliplus/dist
 *   node script/build/bundle-fuse.mjs --help                # all flags
 *
 * Exit codes this tool returns (the constants live in
 * script/build/bundle-size-lib.mjs — that file is the source, and
 * bundle-fuse.test.ts pins each mapping):
 *   0 = all under cap
 *   1 = fuse tripped, or no bundles found
 *   3 = an artifact has no cap (needs review to add one)
 * The threshold (2) and no-baseline (4) codes belong to bundle-size-check.
 *
 * This reads the MINIFIED artifacts, so run `npm run build` before invoking
 * it. `npm run build:dev` (what `make test` uses, for the vitest-side
 * assertions that expect unminified source tokens) overwrites the same files
 * and would leave this gate measuring a far larger bundle than the one that
 * ships. The gate now detects that state via the `.dev-build` marker
 * (devDistMessage in bundle-size-lib.mjs) and refuses to measure rather than
 * reporting breaches that do not exist in what ships.
 */
import { runCli, usageText } from "../arg-parser.mjs";
import {
  BASE_SPEC,
  EXIT_FUSE,
  EXIT_OK,
  EXIT_UNKNOWN,
  ROOT,
  devDistMessage,
  fmtBytes,
  parseArgsWithBase,
  readSizes,
} from "./bundle-size-lib.mjs";
import { FAIL, OK, STATUS_GLYPH, WARN } from "./glyph.mjs";
import { resolve } from "node:path";

// Absolute brotli-byte ceiling per artifact. Each value is `2 * measured`
// at the commit that set it (50d0723d), rounded up to the nearest 5 KB.
// Raising one here is a review event — the PR should name the change that
// made the current value too tight.
const FUSE_CAPS = {
  "foliplus-LayerControl.min.js": 85_000, // measured 46,996
  // Raised from 85,000 after the kind-dictionary batch added the five shared
  // tables (FILL_SCALE_KIND, LAYER_MUTATION_KIND, PANE_RELEASE_KIND,
  // VALIDATION_KIND, TIMER_KIND); the previous cap had less than 1 KB of
  // headroom and the growth is deliberate, not an accidental inline.
  "foliplus-common.min.js": 90_000, // measured 85,123
  "foliplus-MeasureControl.min.js": 50_000, // measured 13,992
  "foliplus-ExportControl.min.js": 40_000, // measured 12,272
  "foliplus-HeatmapControl.min.js": 30_000, // measured 10,286
  "foliplus-SearchControl.min.js": 15_000, // measured 5,114
  "foliplus-common.min.css": 10_000, // measured 6,273
  "foliplus-LayerControl.min.css": 10_000, // measured 3,570
  "foliplus-FullscreenControl.min.js": 5_000, // measured 1,312
  "foliplus-LocateControl.min.js": 5_000, // measured 1,039
  "foliplus-ExportControl.min.css": 5_000, // measured 933
  "foliplus-MeasureControl.min.css": 5_000, // measured 709
  "foliplus-HeatmapControl.min.css": 5_000, // measured 303
  "foliplus-ScaleControl.min.js": 5_000, // measured 402
  "foliplus-SearchControl.min.css": 5_000, // measured 460
  "foliplus-FullscreenControl.min.css": 5_000, // measured 230
  "foliplus-ScaleControl.min.css": 5_000, // measured 196
  "foliplus-LocateControl.min.css": 5_000, // measured 105
};

const renderTable = rows => {
  const lines = [];
  const fileWidth = Math.max(...rows.map(r => r.file.length), "artifact".length);
  lines.push(
    `${"artifact".padEnd(fileWidth)}   measured    cap       headroom  status`,
  );
  for (const r of rows) {
    const headroom = r.cap - r.measured;
    const headroomStr =
      r.cap == null ? "     —" : `${(headroom / 1024).toFixed(1)} KB`.padStart(8);
    const capStr = r.cap == null ? "   —" : fmtBytes(r.cap).padStart(7);
    lines.push(
      `${r.file.padEnd(fileWidth)}   ${fmtBytes(r.measured).padStart(8)}  ${capStr}  ${headroomStr}  ${STATUS_GLYPH[r.status]}`,
    );
  }
  // The totalCap column excludes uncapped rows (they have no cap to sum),
  // otherwise an uncapped artifact silently contributes 0 and the total
  // undercounts — the reader sees "92 KB cap" when only 14 of 18 bundles
  // actually have caps. `N of M capped` makes the gap explicit.
  const capped = rows.filter(r => r.cap != null);
  const totalMeasured = rows.reduce((a, r) => a + r.measured, 0);
  const totalCap = capped.reduce((a, r) => a + r.cap, 0);
  const totalLabel =
    capped.length === rows.length
      ? `${rows.length} bundles`
      : `${capped.length} of ${rows.length} capped`;
  lines.push("");
  lines.push(
    `${"TOTAL".padEnd(fileWidth)}   ${fmtBytes(totalMeasured).padStart(8)}  ${fmtBytes(totalCap).padStart(7)}  ${totalLabel}`,
  );
  return lines.join("\n");
};

/** One 5 KB rounding step: a cap is `2 * measured` rounded UP to 5 KB. */
const CAP_ROUNDING_BYTES = 5_000;

/** The cap must leave at least this much room over the measured size: a cap
 *  equal to the current size is already a silent ceiling, and the next byte
 *  turns a green build red without a reviewable number. */
const MIN_HEADROOM_BYTES = 1_024;

/** Caps that no longer look like `2 * measured` rounded up to 5 KB, as
 *  human-readable lines. Raising a cap is a review event, so this only warns:
 *  a cap far above the documented derivation is the sign it was not re-derived
 *  after the artifact shrank. */
const headroomWarnings = rows =>
  rows
    .filter(r => r.cap != null && r.cap > 2 * r.measured + CAP_ROUNDING_BYTES)
    .map(
      r =>
        `${r.file}: cap ${fmtBytes(r.cap)} is above 2 x measured (${fmtBytes(r.measured)}) + 5 KB - re-review the cap`,
    );

/** Caps that leave less than {@link MIN_HEADROOM_BYTES} over the measured size,
 *  as human-readable lines. A warning, not a failure: the fuse still holds
 *  today, but the cap no longer describes a reviewed ceiling. */
const headroomFloorWarnings = rows =>
  rows
    .filter(r => r.cap != null && r.cap - r.measured < MIN_HEADROOM_BYTES)
    .map(
      r =>
        `${r.file}: cap ${fmtBytes(r.cap)} leaves under 1 KB over measured (${fmtBytes(r.measured)}) - raise the cap or shrink the bundle`,
    );

const fuse = (options, root = ROOT, deps = {}) => {
  // A dev (unminified) dist would make every cap verdict misleading; refuse it
  // up front rather than publishing a table nobody can act on.
  const devMsg = devDistMessage(root, deps);
  if (devMsg) {
    console.error(`${FAIL}  ${devMsg}`);
    return EXIT_FUSE;
  }
  const sizes = readSizes(root);
  if (!Object.keys(sizes).length) {
    console.error("No bundles found in foliplus/dist/. Run `npm run build` first.");
    return EXIT_FUSE;
  }
  const rows = Object.entries(sizes).map(([file, measured]) => {
    const cap = FUSE_CAPS[file] ?? null;
    const status = cap == null ? "missing" : measured > cap ? "over" : "same";
    return { file, measured, cap, status };
  });
  // Sort by size descending so the biggest offenders land on top; missing
  // rows bubble up regardless so a new bundle can't hide at the bottom.
  rows.sort((a, b) => {
    const aMissing = a.status === "missing" ? 0 : 1;
    const bMissing = b.status === "missing" ? 0 : 1;
    if (aMissing !== bMissing) return aMissing - bMissing;
    return b.measured - a.measured;
  });
  const trips = rows.filter(r => r.status === "over");
  const unknowns = rows.filter(r => r.status === "missing");

  console.log(renderTable(rows));

  for (const line of headroomWarnings(rows)) {
    console.log(`${WARN}  ${line}`);
  }
  for (const line of headroomFloorWarnings(rows)) {
    console.log(`${WARN}  ${line}`);
  }

  if (trips.length > 0) {
    console.error(
      `\n${STATUS_GLYPH.over} ${trips.length} bundle(s) over fuse cap:\n${trips
        .map(
          r =>
            `  ${r.file}: ${fmtBytes(r.measured)} / cap ${fmtBytes(r.cap)} (+${fmtBytes(r.measured - r.cap)})`,
        )
        .join("\n")}`,
    );
    console.error(
      `${WARN} the fuse is an absolute ceiling — raise the cap only after reviewing whether the growth is deliberate.`,
    );
    return EXIT_FUSE;
  }
  if (unknowns.length > 0) {
    console.error(
      `\n${STATUS_GLYPH.missing} ${unknowns.length} bundle(s) with no fuse cap:\n${unknowns.map(r => `  ${r.file}: ${fmtBytes(r.measured)}`).join("\n")}\n${WARN} add a cap in script/build/bundle-fuse.mjs after review, or rename the bundle so it matches an existing cap.`,
    );
    return EXIT_UNKNOWN;
  }
  console.log(`\n${OK} All ${rows.length} bundles under fuse cap.`);
  return EXIT_OK;
};

export {
  EXIT_FUSE,
  EXIT_OK,
  EXIT_UNKNOWN,
  FUSE_CAPS,
  fuse,
  headroomFloorWarnings,
  headroomWarnings,
  main,
  readSizes,
};

/** CLI entry: parse argv, run the fuse, and exit with its verdict. Exported so
 *  tests can drive the exact CLI flow with an injected argv instead of
 *  spawning a process. */
const main = (argv = process.argv.slice(2), deps = {}) => {
  const options = parseArgsWithBase(argv);
  if (options.help) {
    console.log(usageText(BASE_SPEC));
    return EXIT_OK;
  }
  if (options.errors.length) {
    console.error(options.errors.join("\n"));
    console.error(usageText(BASE_SPEC));
    return EXIT_FUSE;
  }
  const root = options.root ? resolve(options.root) : ROOT;
  const code = fuse(options, root, deps);
  return code;
};

// CLI entry point: `node script/build/bundle-fuse.mjs [--root=<path>]`.
// Guarded so importing this module has no side effects.
runCli(main, import.meta.url);
