#!/usr/bin/env node
// script/check/persistence-bench — runs the persistence kernel benchmarks (the
// legacy whole-domain comparison and the path-write workload) in several
// independent processes and reports per-cadence distributions instead of one
// lucky run. CI is report-only (exit 0 unless a run fails); `--release`
// applies the documented admission bars against a saved baseline, so a noisy
// single process can never fake or block a merge on its own. Release admission
// requires at least 8 processes: a 4-process median swings more than the bars.
// It never invents numbers: a failed or unparsable child is reported as missing.
import { parseArgs, runCli, usageText } from "../arg-parser.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Repo root, resolved at use: importing this module must not probe the fs. */
const repoRootPath = () => repoRoot(import.meta.url);
const vitestPath = () => resolve(repoRootPath(), "node_modules/vitest/vitest.mjs");
/** The legacy whole-domain comparison and the path-write workload. */
const BENCH_FILES = [
  "test/js/perf/persistenceKernel.bench.test.ts",
  "test/js/perf/persistenceKernel.pathWrite.bench.test.ts",
];
const BENCH_LINE_RE =
  /\[persistence bench\]\s+(?:(\w+) )?(\d+) patches\/flush: old (?:min|med) ([\d.]+)ms [^|]*\| kernel (?:min|med) ([\d.]+)ms [^|]*\| ratio ([\d.]+)x/;

const CLI_SPEC = {
  processes: {
    type: "number",
    default: 8,
    desc: "independent processes (default 8; --release needs >= 8)",
  },
  "save-baseline": {
    type: "string",
    default: "",
    desc: "write this run's report as the admission baseline",
  },
  baseline: {
    type: "string",
    default: "",
    desc: "compare against a saved baseline",
  },
  ["release"]: {
    type: "bool",
    desc: "apply the admission bars; exits 1 when a row is BELOW",
  },
};

const USAGE = [
  "usage: node script/check/persistence-bench.mjs [options]",
  "",
  "Runs the persistence kernel benchmarks in independent processes and reports",
  "per-cadence ratio distributions (median/min/max across processes).",
  "",
  usageText(CLI_SPEC),
  "",
  'Without --release the run is report-only. The path rows ("path:<cadence>") compare',
  "whole-domain submits with path patches at the same cadence.",
].join("\n");

const main = (argv = process.argv.slice(2)) => {
  const options = parseArgs(argv, CLI_SPEC);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const processesError = options.errors.find(error => error.startsWith("--processes "));
  if (processesError) {
    const got = /: (.+)$/.exec(processesError)?.[1] ?? "";
    console.error(
      `[persistence-bench] --processes needs a positive integer, got ${got}`,
    );
    return 2;
  }
  if (options.errors.length > 0) {
    for (const error of options.errors) console.error(`[persistence-bench] ${error}`);
    console.error(USAGE);
    return 2;
  }

  const processes = options.processes;
  if (!Number.isInteger(processes) || processes < 1) {
    console.error(
      `[persistence-bench] --processes needs a positive integer, got ${processes}`,
    );
    return 2;
  }
  const baselinePath = options.baseline;
  const saveBaselinePath = options["save-baseline"];
  const isRelease = options["release"];
  if (isRelease && processes < 8) {
    console.error(
      `[persistence-bench] --release needs at least 8 processes (got ${processes}): a smaller run's median swings more than the admission bars. Re-run with --processes 8, or drop --release for a report-only run.`,
    );
    return 2;
  }
  if (saveBaselinePath !== "") {
    // Create the parent before the (possibly minutes-long) run: a missing
    // directory must not throw away the measurements at the last step.
    mkdirSync(dirname(resolve(saveBaselinePath)), { recursive: true });
  }

  /** Median of one non-empty sample list (every bucket is built from rows). */
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  };
  const round = value => Number(value.toFixed(3));

  /** One child process; returns parsed rows or null after reporting why. */
  const runOnce = index => {
    const result = spawnSync(process.execPath, [vitestPath(), "run", ...BENCH_FILES], {
      cwd: repoRootPath(),
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
    });
    if (result.error !== undefined || result.status !== 0) {
      const reason = result.error?.message ?? result.signal ?? `exit ${result.status}`;
      console.error(`[process ${index + 1}/${processes}] failed: ${reason}`);
      return null;
    }
    const rows = [];
    for (const match of `${result.stdout}\n${result.stderr}`.matchAll(
      new RegExp(BENCH_LINE_RE.source, "g"),
    )) {
      rows.push({
        workload: match[1] ?? "",
        cadence: Number(match[2]),
        oldMin: Number(match[3]),
        kernelMin: Number(match[4]),
        ratio: Number(match[5]),
      });
    }
    if (rows.length === 0) {
      console.error(`[process ${index + 1}/${processes}] produced no bench rows`);
      return null;
    }
    return rows;
  };

  const runs = [];
  for (let index = 0; index < processes; index += 1) {
    const rows = runOnce(index);
    if (rows !== null) runs.push(rows);
  }
  if (runs.length < Math.min(2, processes)) {
    console.error(
      `[persistence-bench] only ${runs.length} usable process(es); no distribution to report`,
    );
    return isRelease ? 2 : 0;
  }

  /** cadence -> every sample across processes, per side and as a ratio. The
   *  admission value is the ratio of the per-side medians, not the median of
   *  per-process ratios: a single process can pair a lucky baseline round with
   *  an unlucky path round, and its ratio then swings several fold (observed
   *  0.47x..2.41x for one row) while each side's median stays put. */
  const byCadence = new Map();
  for (const rows of runs) {
    for (const row of rows) {
      const key =
        row.workload === "" ? String(row.cadence) : `${row.workload}:${row.cadence}`;
      const bucket = byCadence.get(key) ?? { ratios: [], old: [], kernel: [] };
      bucket.ratios.push(row.ratio);
      bucket.old.push(row.oldMin);
      bucket.kernel.push(row.kernelMin);
      byCadence.set(key, bucket);
    }
  }
  const cadences = {};
  for (const [key, bucket] of [...byCadence].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  )) {
    const oldMedian = median(bucket.old);
    const kernelMedian = median(bucket.kernel);
    cadences[key] = {
      samples: bucket.ratios.length,
      ratio: round(oldMedian / kernelMedian),
      median: round(median(bucket.ratios)),
      min: round(Math.min(...bucket.ratios)),
      max: round(Math.max(...bucket.ratios)),
      oldMedian: round(oldMedian),
      kernelMedian: round(kernelMedian),
    };
  }
  const report = {
    head: (() => {
      const git = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
        encoding: "utf8",
      });
      return git.status === 0 ? git.stdout.trim() : "unknown";
    })(),
    processes: runs.length,
    cadences,
  };
  console.log(JSON.stringify(report, null, 2));

  if (saveBaselinePath !== "") {
    writeFileSync(resolve(saveBaselinePath), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`[persistence-bench] baseline saved to ${saveBaselinePath}`);
  }

  if (baselinePath !== "") {
    if (!existsSync(resolve(baselinePath))) {
      console.error(`[persistence-bench] baseline not found: ${baselinePath}`);
      return isRelease ? 2 : 0;
    }
    const baseline = JSON.parse(readFileSync(resolve(baselinePath), "utf8"));
    // Every saved row must carry the aggregated ratio: checking only the first
    // key would let a mixed old/new baseline skip the remaining rows as
    // `undefined` instead of refusing it.
    const staleRows = Object.keys(baseline.cadences ?? {}).filter(
      key => baseline.cadences[key]?.ratio == null,
    );
    if (staleRows.length > 0) {
      console.error(
        `[persistence-bench] baseline ${baselinePath} predates the aggregated ratio for ${staleRows.join(", ")}; re-save it with this script version`,
      );
      return isRelease ? 2 : 0;
    }
    /** Admission bar by cadence: a 1000/flush row may not fall more than 10%
     *  behind its baseline ratio, the 1/10/100 rows more than 15%. */
    const barFor = key => (Number(key.split(":").pop()) >= 1000 ? 0.9 : 0.85);
    const keys = [
      ...new Set([...Object.keys(cadences), ...Object.keys(baseline.cadences ?? {})]),
    ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    let pass = true;
    for (const key of keys) {
      const bar = barFor(key);
      const now = cadences[key]?.ratio;
      const before = baseline.cadences?.[key]?.ratio;
      if (now == null) {
        // A row the baseline knows and this run lost (a failed child) is not a
        // silent pass: release admission needs every saved row measured.
        console.log(`[persistence-bench] ${key}: no sample this run`);
        pass = false;
        continue;
      }
      if (before == null) {
        console.log(`[persistence-bench] ${key}: no baseline sample (skip)`);
        continue;
      }
      // `now` is defined here, so the row exists and carries its sample count.
      const samples = cadences[key].samples;
      if (isRelease && samples < 8) {
        // One sample per process: a row averaged over fewer than eight swings
        // more than the bars, so it is not admission evidence.
        console.log(
          `[persistence-bench] ${key}: only ${samples} sample(s), need 8 for release`,
        );
        pass = false;
        continue;
      }
      const keep = now / before;
      const ok = keep >= bar;
      if (!ok) pass = false;
      console.log(
        `[persistence-bench] ${key}: ratio ${now}x vs baseline ${before}x = ${(keep * 100).toFixed(1)}% (bar ${(bar * 100).toFixed(0)}%) ${ok ? "OK" : "BELOW"}`,
      );
    }
    if (isRelease && !pass) {
      console.error("[persistence-bench] release admission failed");
      return 1;
    }
  }
  return 0;
};

runCli(main, import.meta.url);

// Exported for the tests: the argv-level entry is driven in-process (a spawned
// child is invisible to the coverage collector), and every branch here is a
// code path worth pinning.
export { main };
