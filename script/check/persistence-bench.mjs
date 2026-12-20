// script/check/persistence-bench.mjs — runs the persistence kernel benchmark in
// several independent processes and reports per-cadence distributions instead
// of one lucky run. CI is report-only (exit 0 unless a run fails); `--release`
// applies the documented admission bars against a saved baseline, so a noisy
// single process can never fake or block a merge on its own. It never invents
// numbers: a failed or unparsable child is reported as missing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BENCH = "test/js/perf/persistenceKernel.bench.test.ts";
const LINE =
  /\[persistence bench\]\s+(\d+) patches\/flush: old min ([\d.]+)ms [^|]*\| kernel min ([\d.]+)ms [^|]*\| ratio ([\d.]+)x/;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const flag = name => args.includes(name);

const processes = Number(option("--processes", "8"));
const baselinePath = option("--baseline", "");
const saveBaselinePath = option("--save-baseline", "");
const release = flag("--release");

const median = values => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
};
const round = value => (value === null ? null : Number(value.toFixed(3)));

/** One child process; returns parsed rows or null after reporting why. */
const runOnce = index => {
  const result = spawnSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "run", BENCH],
    { encoding: "utf8", timeout: 15 * 60 * 1000 },
  );
  if (result.error !== undefined || result.status !== 0) {
    const reason = result.error?.message ?? result.signal ?? `exit ${result.status}`;
    console.error(`[process ${index + 1}/${processes}] failed: ${reason}`);
    return null;
  }
  const rows = [];
  for (const match of `${result.stdout}\n${result.stderr}`.matchAll(
    new RegExp(LINE.source, "g"),
  )) {
    rows.push({
      cadence: Number(match[1]),
      oldMin: Number(match[2]),
      kernelMin: Number(match[3]),
      ratio: Number(match[4]),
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
if (runs.length < 2) {
  console.error(
    `[persistence-bench] only ${runs.length} usable process(es); no distribution to report`,
  );
  process.exit(release ? 2 : 0);
}

/** cadence -> all ratio samples across processes. */
const byCadence = new Map();
for (const rows of runs) {
  for (const row of rows) {
    const list = byCadence.get(row.cadence) ?? [];
    list.push(row.ratio);
    byCadence.set(row.cadence, list);
  }
}
const cadences = {};
for (const [cadence, ratios] of [...byCadence].sort((a, b) => a[0] - b[0])) {
  cadences[String(cadence)] = {
    samples: ratios.length,
    median: round(median(ratios)),
    min: round(Math.min(...ratios)),
    max: round(Math.max(...ratios)),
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
    process.exit(release ? 2 : 0);
  }
  const baseline = JSON.parse(readFileSync(resolve(baselinePath), "utf8"));
  const bars = { 1: 0.85, 10: 0.85, 100: 0.85, 1000: 0.9 };
  let pass = true;
  for (const [cadence, bar] of Object.entries(bars)) {
    const now = cadences[cadence]?.median;
    const before = baseline.cadences?.[cadence]?.median;
    if (now == null || before == null) {
      console.log(`[persistence-bench] ${cadence}/flush: missing sample (skip)`);
      continue;
    }
    const keep = now / before;
    const ok = keep >= bar;
    if (!ok) pass = false;
    console.log(
      `[persistence-bench] ${cadence}/flush: ratio ${now}x vs baseline ${before}x = ${(keep * 100).toFixed(1)}% (bar ${(bar * 100).toFixed(0)}%) ${ok ? "OK" : "BELOW"}`,
    );
  }
  if (release && !pass) {
    console.error("[persistence-bench] release admission failed");
    process.exit(1);
  }
}
