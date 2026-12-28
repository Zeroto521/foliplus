#!/usr/bin/env node
// script/check/typecheck-test — test typecheck gates only on test/js lines, so loose CDN globals cannot mask real test errors
/**
 * Typecheck the test suite and gate only on the `test/js` lines.
 *
 * `npm run typecheck:tests` used to report the raw program. Now that the
 * program is part of `npm run typecheck` it needs the same boundary the
 * production gate has: `test/js/globals.d.ts` declares the CDN globals
 * (`L`, `ss`, `turf`, …) loose so mocked fakes stay assignable, and that
 * cascades TS7006/TS18046 into ~20 production lines the tests pull in as
 * imports. Those files are checked strictly by the root tsconfig (the first
 * step of `npm run typecheck`), so filtering them here loses nothing — and
 * filtering anything else would hide real test errors, which is the failure
 * mode this script exists to prevent.
 *
 * The parsing and the split are pure so they can be asserted directly; only
 * `runTsc` and the `main` shell touch the filesystem or the exit status.
 */
import { isEntry } from "../args.mjs";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Resolve the target repo root from CLI args or `process.cwd()`.
 *
 *  `npm run` sets cwd to the package.json directory, so the default case
 *  is the tree that owns the script. A caller running this script from a
 *  different tree (e.g. `node /main/checkout/script/check/typecheck-test.mjs`
 *  from a worktree) deliberately checks that tree instead. Unlike the scan
 *  guards, cwd is validated here: a non-repo cwd is a loud error, not an
 *  empty pass.
 *
 *  Pass `--root <dir>` to target a specific tree explicitly.
 *
 *  @param {string[]} argv — CLI args (defaults to process.argv.slice(2))
 *  @returns {string} absolute path to the target repo root
 *  @throws {Error} when cwd is not a repo root and no --root is given
 */
const resolveRoot = (argv = process.argv.slice(2)) => {
  const rootIdx = argv.indexOf("--root");
  if (rootIdx !== -1) {
    const override = argv[rootIdx + 1];
    if (override !== undefined) return resolve(override);
  }
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, "package.json"))) return cwd;
  throw new Error(
    `typecheck-test: process.cwd() is not a repo root (no package.json in "${cwd}"). ` +
      `Pass --root <dir> to target a specific tree, or cd to the repo root.`,
  );
};

/**
 * Paths whose errors belong to the production program, not this one. tsc
 * reports paths relative to the program root, so this is a repo-relative
 * prefix — `.claude/` and similar siblings are not in the program's include
 * set and can never surface here.
 */
const PRODUCTION_PATH_RE = /^foliplus\//;

/**
 * The subset of spawnSync's result this script reads. Looser than
 * `SpawnSyncReturns` on purpose: `main` is called with fakes in its tests.
 *
 * @typedef {{error?: unknown, status?: number | null, stdout?: string, stderr?: string}} SpawnResult
 */

/**
 * Group tsc output into one block per error. A block starts at a line of the
 * form `path(line,col): error TSxxxx:`; continuation lines (nested type
 * listings) belong to the preceding block. Lines that carry no path are kept
 * as their own block so a config-level failure is never filtered away.
 *
 * @param {string} text — tsc stdout + stderr
 * @returns {{path: string, lines: string[]}[]}
 */
const parseErrors = text => {
  const blocks = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(/^(\S+?)\(\d+,\d+\):\s*error TS\d+/);
    if (match) {
      current = { path: match[1], lines: [line] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      blocks.push({ path: "", lines: [line] });
    }
  }
  return blocks;
};

/**
 * The filter itself: production blocks out, everything else gating. The count
 * of dropped blocks is returned so the summary can state how much was
 * filtered — an unexplained filter is where a real test error would hide.
 *
 * @param {{path: string, lines: string[]}[]} blocks — parseErrors output
 * @returns {{gated: {path: string, lines: string[]}[], filtered: number}}
 */
const filterProduction = blocks => {
  const gated = [];
  let filtered = 0;
  for (const block of blocks) {
    if (PRODUCTION_PATH_RE.test(block.path)) filtered += 1;
    else gated.push(block);
  }
  return { gated, filtered };
};

/** The only tsc invocation; `spawn` is injectable so the call is testable. */
const runTsc = ({
  spawn = spawnSync,
  execPath = process.execPath,
  cwd = process.cwd(),
} = {}) =>
  spawn(
    execPath,
    [
      resolve(cwd, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--pretty",
      "false",
      "-p",
      "test/js/tsconfig.json",
    ],
    { cwd, encoding: "utf8" },
  );

/**
 * One pass: run tsc, filter, report. Returns the exit code rather than
 * exiting, so the shell can run in-process without killing the caller.
 * Status 2 is tsc's "compilation failed", which still carries usable output.
 *
 * @param {{run?: () => SpawnResult, spawn?: typeof spawnSync, log?: (text: string) => void, error?: (text: string) => void, argv?: string[]}} options
 * @returns {number} the process exit code
 */
const main = ({
  run,
  spawn = spawnSync,
  log = console.log,
  error = console.error,
  argv = process.argv.slice(2),
} = {}) => {
  let out;
  if (run) {
    out = run();
  } else {
    let root;
    try {
      root = resolveRoot(argv);
    } catch (e) {
      /* v8 ignore next -- resolveRoot only throws Error (which always has
       *  .message), so the `?? e` fallback is defensive and unreachable
       *  from any real caller. */
      error(String(e.message ?? e));
      return 1;
    }
    out = runTsc({ cwd: root, spawn });
  }

  if (out.error || (out.status !== 0 && out.status !== 2)) {
    // Non-expected exit code: dump stdout+stderr so the caller can diagnose.
    // Status 1 with no stdout is a config-level TS5xxx error (tsconfig path,
    // missing @types) — without the output the failure is opaque.
    const diag = [out.stdout, out.stderr].filter(Boolean).join("\n");
    error(out.error ? String(out.error) : diag || `tsc exited ${out.status}`);
    return 1;
  }

  const { gated, filtered } = filterProduction(
    parseErrors(`${out.stdout ?? ""}\n${out.stderr ?? ""}`),
  );
  if (gated.length) {
    for (const block of gated) error(block.lines.join("\n"));
    return 1;
  }

  log(`test/js typecheck: 0 errors (production lines filtered by design: ${filtered})`);
  return 0;
};

/**
 * Whether node was told to run this file, rather than some test importing it.
 * Both sides are taken as arguments so the comparison is testable without
 * touching `process`.
 *
 * @param {string} importMetaUrl the caller's own `import.meta.url`
 * @param {string | undefined} argv1 node's `process.argv[1]`
 * @returns {boolean}
 */
// Kept for the existing import surface; the primitive is isEntry.
const isMain = isEntry;

// The module's only load-time side effect. One expression, so the decision and
// the action sit on the same line and importing the module leaves nothing
// behind.
/* v8 ignore next -- CLI entry point; exercised by the shell, not by
 *  vitest. main() is exported and covered by typecheck-test.test.ts; only
 *  the "am I the entry module and should I run main" branch is untestable
 *  from a test runner. */
process.exitCode = isEntry(import.meta.url, process.argv[1])
  ? main()
  : process.exitCode;

export {
  PRODUCTION_PATH_RE,
  filterProduction,
  isMain,
  main,
  parseErrors,
  resolveRoot,
  runTsc,
};
