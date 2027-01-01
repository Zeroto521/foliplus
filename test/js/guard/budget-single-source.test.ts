// test/js/guard/budget-single-source.test.ts — the structural and performance
// budgets have one source: script/budget.json.
//
// Every gate reads its threshold from the table (the Node gates through the
// budgets loader, the Python gate from the JSON directly), so changing a
// budget number is one edit and the gates cannot drift apart. This guard keeps
// the table honest: the loader equals the JSON, the JS gates export the
// table's numbers, and every table entry has a consumer that still reads it.
// A stale entry (no consumer, or a consumer that stopped reading) fails; the
// injected mutations at the bottom prove the checks have teeth.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS } from "#script/budget.mjs";
import { MIN_GROWTH_BYTES, parseArgs } from "#script/build/bundle-size-check.mjs";
import { SUPPORT_LIMIT, TEST_LIMIT } from "#script/check/test-size.mjs";

const ROOT = process.cwd();
const BUDGET_FILE = "script/budget.json";
const table = JSON.parse(readFileSync(resolve(ROOT, BUDGET_FILE), "utf8"));

/** Flatten the table to dotted leaf paths (bundle.growthPct, ...). */
const leafPaths = (value: unknown, prefix = ""): string[] => {
  if (value === null || typeof value !== "object") return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    leafPaths(child, prefix ? `${prefix}.${key}` : key),
  );
};

type Consumer = { file: string; token: string };

/** Each leaf path names the consumer that must read it and the source token
 *  that proves the read. The Python gate reads the JSON directly, so its token
 *  is the key as spelled in the Python source. */
const CONSUMERS: Record<string, Consumer[]> = {
  "bundle.growthPct": [
    {
      file: "script/build/bundle-size-check.mjs",
      token: "BUDGETS.bundle.growthPct",
    },
  ],
  "bundle.minGrowthBytes": [
    {
      file: "script/build/bundle-size-check.mjs",
      token: "BUDGETS.bundle.minGrowthBytes",
    },
  ],
  "testSize.testLines": [
    { file: "script/check/test-size.mjs", token: "BUDGETS.testSize.testLines" },
  ],
  "testSize.supportLines": [
    { file: "script/check/test-size.mjs", token: "BUDGETS.testSize.supportLines" },
  ],
  "moduleSize.controlCodeLines": [
    {
      file: "script/check/module_size_check.py",
      token: '["moduleSize"]["controlCodeLines"]',
    },
  ],
  "perf.collision.overlapping500Ms": [
    {
      file: "test/js/perf/collision.test.ts",
      token: "BUDGETS.perf.collision.overlapping500Ms",
    },
  ],
  "perf.collision.separated500Ms": [
    {
      file: "test/js/perf/collision.test.ts",
      token: "BUDGETS.perf.collision.separated500Ms",
    },
  ],
  "perf.collision.documented200Ms": [
    {
      file: "test/js/perf/collision.test.ts",
      token: "BUDGETS.perf.collision.documented200Ms",
    },
  ],
  "perf.collision.scaleRatioMax": [
    {
      file: "test/js/perf/collision.test.ts",
      token: "BUDGETS.perf.collision.scaleRatioMax",
    },
  ],
  "perf.aggregate10kMs": [
    {
      file: "test/js/core/layer/resolve/aggregate.test.ts",
      token: "BUDGETS.perf.aggregate10kMs",
    },
  ],
  "perf.renderDraw5000Ms": [
    {
      file: "test/js/perf/render.test.ts",
      token: "BUDGETS.perf.renderDraw5000Ms",
    },
  ],
  "perf.layerReads10kMs": [
    {
      file: "test/js/perf/layerReadCosts.bench.test.ts",
      token: "BUDGETS.perf.layerReads10kMs",
    },
  ],
  "perf.facts10kMs": [
    {
      file: "test/js/perf/layerReadCosts.bench.test.ts",
      token: "BUDGETS.perf.facts10kMs",
    },
  ],
  "perf.factsRatioMax": [
    {
      file: "test/js/perf/layerReadCosts.bench.test.ts",
      token: "BUDGETS.perf.factsRatioMax",
    },
  ],
  "perf.viewResolve2000MedianMs": [
    {
      file: "test/js/perf/viewParser.bench.test.ts",
      token: "BUDGETS.perf.viewResolve2000MedianMs",
    },
  ],
  "perf.labelReplayDivisor": [
    {
      file: "test/js/control/LayerControl/label/labelReplayPerf.test.ts",
      token: "BUDGETS.perf.labelReplayDivisor",
    },
  ],
};

const sources = (): Map<string, string> => {
  const files = new Set(
    Object.values(CONSUMERS).flatMap(entries => entries.map(e => e.file)),
  );
  return new Map(
    [...files].map(file => [file, readFileSync(resolve(ROOT, file), "utf8")]),
  );
};

/** Problems for a table against the consumer index: a leaf with no consumer,
 *  a consumer that no longer reads its leaf, or a consumer entry whose leaf
 *  left the table. Pure so the mutation cases below can prove it is not
 *  vacuous. */
const driftProblems = (
  leaves: string[],
  consumers: Record<string, Consumer[]>,
  fileSources: Map<string, string>,
): string[] => {
  const problems: string[] = [];
  for (const leaf of leaves) {
    const entries = consumers[leaf];
    if (!entries || entries.length === 0) {
      problems.push(`no consumer for budget entry ${leaf}`);
      continue;
    }
    for (const entry of entries) {
      const source = fileSources.get(entry.file);
      if (source === undefined) {
        problems.push(`consumer file missing: ${entry.file}`);
      } else if (!source.includes(entry.token)) {
        problems.push(`stale read: ${entry.file} no longer reads ${leaf}`);
      }
    }
  }
  for (const leaf of Object.keys(consumers)) {
    if (!leaves.includes(leaf)) {
      problems.push(`consumer entry without a table leaf: ${leaf}`);
    }
  }
  return problems;
};

describe("budget single source", () => {
  it("the loader returns exactly the JSON table", () => {
    expect(BUDGETS).toEqual(table);
  });

  it("the JS gates export the table's numbers", () => {
    expect(TEST_LIMIT).toBe(BUDGETS.testSize.testLines);
    expect(SUPPORT_LIMIT).toBe(BUDGETS.testSize.supportLines);
    expect(MIN_GROWTH_BYTES).toBe(BUDGETS.bundle.minGrowthBytes);
    const defaults = parseArgs([]) as unknown as { threshold: number };
    expect(defaults.threshold).toBe(BUDGETS.bundle.growthPct);
  });

  it("every budget entry has a consumer that still reads it", () => {
    expect(driftProblems(leafPaths(table), CONSUMERS, sources())).toEqual([]);
  });

  it("injected RED: a table entry without a consumer is reported", () => {
    expect(
      driftProblems([...leafPaths(table), "perf.ghostMs"], CONSUMERS, sources()),
    ).toEqual(["no consumer for budget entry perf.ghostMs"]);
  });

  it("injected RED: a consumer that stopped reading its entry is reported", () => {
    const mutated = sources();
    mutated.set("script/check/test-size.mjs", "");
    expect(driftProblems(leafPaths(table), CONSUMERS, mutated)).toContain(
      "stale read: script/check/test-size.mjs no longer reads testSize.testLines",
    );
  });

  it("injected RED: a consumer entry whose table leaf was removed is reported", () => {
    const withoutGrowth = leafPaths(table).filter(leaf => leaf !== "bundle.growthPct");
    expect(driftProblems(withoutGrowth, CONSUMERS, sources())).toContain(
      "consumer entry without a table leaf: bundle.growthPct",
    );
  });
});
