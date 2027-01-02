// test/js/guard/budget-single-source.test.ts — the structural and performance
// budgets have one source: script/budget.json.
//
// Every gate reads its threshold from the table (the Node gates through the
// budgets loader, the Python gate from the JSON directly), so changing a
// budget number is one edit and the gates cannot drift apart. This guard keeps
// the table honest: the loader equals the JSON, the JS gates export the
// table's numbers, and every table entry has a consumer that still reads it.
// A stale entry (no consumer, or a consumer that stopped reading) fails, and
// so does a consumer that compares against a hardcoded threshold literal
// instead of the table reference — the read token alone does not prove the
// comparison uses it. The injected mutations at the bottom prove the checks
// have teeth.
import { maskComments } from "./kit/sourceScan.js";
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS } from "#script/budget.mjs";
import { FUSE_CAPS } from "#script/build/bundle-fuse.mjs";
import { MIN_GROWTH_BYTES, parseArgs } from "#script/build/bundle-size-check.mjs";
import { SUPPORT_LIMIT, TEST_LIMIT } from "#script/check/test-size.mjs";

const ROOT = process.cwd();
const BUDGET_FILE = "script/budget.json";
const table = JSON.parse(readFileSync(resolve(ROOT, BUDGET_FILE), "utf8"));
const PERF_DIR = "test/js/perf";

/** The perf-test directory is the budget's home domain: every perf test must
 *  compare through the table, so a hardcoded literal there is a second copy of
 *  a threshold even before the file has a CONSUMERS row. */
const perfTestFiles = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|js|mjs)$/.test(entry.name)) {
        out.push(relative(ROOT, full).replaceAll("\\", "/"));
      }
    }
  };
  walk(resolve(ROOT, PERF_DIR));
  return out.sort();
};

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
  "bundle.fuse.capRoundingBytes": [
    {
      file: "script/build/bundle-fuse.mjs",
      token: "BUDGETS.bundle.fuse.capRoundingBytes",
    },
  ],
  "bundle.fuse.minHeadroomBytes": [
    {
      file: "script/build/bundle-fuse.mjs",
      token: "BUDGETS.bundle.fuse.minHeadroomBytes",
    },
  ],
  "bundle.fuse.caps.foliplus-LayerControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-common.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-MeasureControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-ExportControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-HeatmapControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-SearchControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-common.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-LayerControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-FullscreenControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-LocateControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-ExportControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-MeasureControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-HeatmapControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-ScaleControl.min.js": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-SearchControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-FullscreenControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-ScaleControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
  ],
  "bundle.fuse.caps.foliplus-LocateControl.min.css": [
    { file: "script/build/bundle-fuse.mjs", token: "BUDGETS.bundle.fuse.caps" },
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
  "perf.fillValue.solidAvgCeilingMs": [
    {
      file: "test/js/perf/fillValue.test.ts",
      token: "BUDGETS.perf.fillValue.solidAvgCeilingMs",
    },
  ],
  "perf.fillValue.collectAvgCeilingMs": [
    {
      file: "test/js/perf/fillValue.test.ts",
      token: "BUDGETS.perf.fillValue.collectAvgCeilingMs",
    },
  ],
  "perf.fillValue.ratioMax": [
    {
      file: "test/js/perf/fillValue.test.ts",
      token: "BUDGETS.perf.fillValue.ratioMax",
    },
  ],
  "perf.listRebuildDivisor": [
    {
      file: "test/js/perf/list.test.ts",
      token: "BUDGETS.perf.listRebuildDivisor",
    },
  ],
  "perf.reads.perNodeCeiling": [
    {
      file: "test/js/core/layer/resolve/tree.reads.test.ts",
      token: "BUDGETS.perf.reads.perNodeCeiling",
    },
  ],
  "perf.reads.perNodeRatioMax": [
    {
      file: "test/js/core/layer/resolve/tree.reads.test.ts",
      token: "BUDGETS.perf.reads.perNodeRatioMax",
    },
  ],
};

/** A reviewed non-budget comparison literal, exact per file and literal. A
 *  numeric comparison with a literal other than 0 is otherwise a second copy
 *  of a threshold; `0` stays exempt as an existence/positivity check. */
type LiteralAllowance = { file: string; literal: string; reason: string };

const LITERAL_ALLOWLIST: LiteralAllowance[] = [
  {
    file: "script/build/bundle-size-check.mjs",
    literal: "7",
    reason: "short-SHA display width, not a threshold",
  },
  {
    file: "script/build/bundle-fuse.mjs",
    literal: "2",
    reason:
      "the documented 2x derivation factor for cap headroom warnings, not a gate threshold",
  },
];

/** A numeric literal on either side of a comparison operator, or inside a
 *  vitest threshold matcher. `for (...)` headers are masked first: a loop
 *  bound is structurally not a gate threshold. */
const LITERAL_COMPARISON_PATTERNS = [
  /(?<![=!<>])(?:>=|<=|>|<)\s*(-?\d[\d_]*(?:\.\d+)?)/g,
  /(-?\d[\d_]*(?:\.\d+)?)\s*(?:>=|<=|>|<)/g,
  /\.toBe(?:Less|Greater)Than(?:OrEqual)?\(\s*(-?\d[\d_]*(?:\.\d+)?)\s*\)/g,
];

type LiteralMatch = { literal: string; text: string };

const findLiteralComparisons = (source: string): LiteralMatch[] => {
  const masked = maskComments(source).replace(/\bfor\s*\([^()]*\)/g, " ");
  const matches: LiteralMatch[] = [];
  for (const pattern of LITERAL_COMPARISON_PATTERNS) {
    for (const match of masked.matchAll(pattern)) {
      const literal = match[1] ?? "";
      if (Number(literal.replaceAll("_", "")) === 0) continue;
      matches.push({ literal, text: match[0].trim() });
    }
  }
  return matches;
};

/** Problems for the consumer sources: a comparison against a numeric literal
 *  is a hardcoded threshold unless the exact file+literal is allowlisted. The
 *  read-token check alone stays green when a comparison swaps the budget
 *  reference for its number, so this is the second half of the rule. Pure over
 *  the injected sources so the mutation cases below can prove it is not
 *  vacuous. */
const literalComparisonProblems = (
  consumers: Record<string, Consumer[]>,
  fileSources: Map<string, string>,
  allowlist: LiteralAllowance[] = LITERAL_ALLOWLIST,
  extraFiles: string[] = [],
): string[] => {
  const problems: string[] = [];
  const files = [
    ...new Set([
      ...Object.values(consumers).flatMap(entries => entries.map(entry => entry.file)),
      ...extraFiles,
    ]),
  ];
  for (const file of files) {
    const source = fileSources.get(file);
    if (source === undefined) continue;
    for (const match of findLiteralComparisons(source)) {
      const allowed = allowlist.some(
        entry => entry.file === file && entry.literal === match.literal,
      );
      if (!allowed) {
        problems.push(
          `hardcoded threshold literal ${match.literal} in ${file}: ${match.text}`,
        );
      }
    }
  }
  return problems;
};

/** Allowlist rows that no longer match a real literal comparison are stale and
 *  must be deleted, so the exemption list cannot outlive its reason. */
const staleLiteralAllowances = (
  allowlist: LiteralAllowance[],
  fileSources: Map<string, string>,
): string[] => {
  const stale: string[] = [];
  for (const entry of allowlist) {
    const source = fileSources.get(entry.file);
    const found =
      source !== undefined &&
      findLiteralComparisons(source).some(match => match.literal === entry.literal);
    if (!found) {
      stale.push(`${entry.file}: allowlisted literal ${entry.literal} is stale`);
    }
  }
  return stale;
};

const sources = (): Map<string, string> => {
  const files = new Set([
    ...Object.values(CONSUMERS).flatMap(entries => entries.map(e => e.file)),
    ...perfTestFiles(),
  ]);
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
    expect(parseArgs([])).toMatchObject({ threshold: BUDGETS.bundle.growthPct });
    expect(FUSE_CAPS).toEqual(BUDGETS.bundle.fuse.caps);
  });

  it("every budget entry has a consumer that still reads it", () => {
    expect(driftProblems(leafPaths(table), CONSUMERS, sources())).toEqual([]);
  });

  it("consumers compare through the budget reference, not a threshold literal", () => {
    expect(
      literalComparisonProblems(
        CONSUMERS,
        sources(),
        LITERAL_ALLOWLIST,
        perfTestFiles(),
      ),
    ).toEqual([]);
  });

  it("the perf-test domain scan sees real files", () => {
    expect(perfTestFiles().length).toBeGreaterThan(0);
    expect(perfTestFiles()).toContain("test/js/perf/collision.test.ts");
  });

  it("every literal allowlist entry still matches a real comparison", () => {
    expect(staleLiteralAllowances(LITERAL_ALLOWLIST, sources())).toEqual([]);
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

  it("injected RED: a hardcoded threshold literal with the read token kept is reported", () => {
    const mutated = sources();
    const testSize = mutated.get("script/check/test-size.mjs") ?? "";
    const swapped = testSize.replace("lines > TEST_LIMIT", "lines > 1200");
    expect(swapped).not.toBe(testSize);
    mutated.set("script/check/test-size.mjs", swapped);
    // The old guard only saw the read token: `TEST_LIMIT = BUDGETS...` is still
    // there, so the stale-read check stays green — this is the blind spot.
    expect(driftProblems(leafPaths(table), CONSUMERS, mutated)).toEqual([]);
    expect(literalComparisonProblems(CONSUMERS, mutated)).toContain(
      "hardcoded threshold literal 1200 in script/check/test-size.mjs: > 1200",
    );
  });

  it("injected RED: a hardcoded matcher literal in a perf consumer is reported", () => {
    const mutated = sources();
    const fillValue = mutated.get("test/js/perf/fillValue.test.ts") ?? "";
    const swapped = fillValue.replace(
      "expect(solidAvg).toBeLessThan(SOLID_AVG_CEILING_MS)",
      "expect(solidAvg).toBeLessThan(600)",
    );
    expect(swapped).not.toBe(fillValue);
    mutated.set("test/js/perf/fillValue.test.ts", swapped);
    expect(driftProblems(leafPaths(table), CONSUMERS, mutated)).toEqual([]);
    expect(literalComparisonProblems(CONSUMERS, mutated)).toContain(
      "hardcoded threshold literal 600 in test/js/perf/fillValue.test.ts: .toBeLessThan(600)",
    );
  });

  it("injected RED: a hardcoded literal in the Python gate is reported", () => {
    const mutated = sources();
    const moduleSize = mutated.get("script/check/module_size_check.py") ?? "";
    const swapped = moduleSize.replace(
      "count := code_lines(path)) > LIMIT",
      "count := code_lines(path)) > 300",
    );
    expect(swapped).not.toBe(moduleSize);
    mutated.set("script/check/module_size_check.py", swapped);
    expect(driftProblems(leafPaths(table), CONSUMERS, mutated)).toEqual([]);
    expect(literalComparisonProblems(CONSUMERS, mutated)).toContain(
      "hardcoded threshold literal 300 in script/check/module_size_check.py: > 300",
    );
  });

  it("injected RED: a hardcoded literal in the structure-read budget consumer is reported", () => {
    const mutated = sources();
    const file = "test/js/core/layer/resolve/tree.reads.test.ts";
    const source = mutated.get(file) ?? "";
    const swapped = source.replace(
      "toBeLessThanOrEqual(READS_PER_NODE_CEILING * nodes)",
      "toBeLessThanOrEqual(25)",
    );
    expect(swapped).not.toBe(source);
    mutated.set(file, swapped);
    expect(literalComparisonProblems(CONSUMERS, mutated)).toContain(
      `hardcoded threshold literal 25 in ${file}: .toBeLessThanOrEqual(25)`,
    );
  });

  it("injected RED: a hardcoded threshold literal in a perf test with no CONSUMERS row is reported", () => {
    const mutated = sources();
    const file = "test/js/perf/filterCompiled.bench.test.ts";
    const source = mutated.get(file) ?? "";
    mutated.set(file, `${source}\nconst probe = () => expect(1).toBeLessThan(2000);\n`);
    expect(
      literalComparisonProblems(CONSUMERS, mutated, LITERAL_ALLOWLIST, perfTestFiles()),
    ).toContain(`hardcoded threshold literal 2000 in ${file}: .toBeLessThan(2000)`);
  });

  it("injected RED: a stale literal allowlist entry is reported", () => {
    expect(
      staleLiteralAllowances(
        [
          {
            file: "script/check/test-size.mjs",
            literal: "999",
            reason: "ghost",
          },
        ],
        sources(),
      ),
    ).toEqual(["script/check/test-size.mjs: allowlisted literal 999 is stale"]);
  });
});
