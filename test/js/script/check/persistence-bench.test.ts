// test/js/script/check/persistence-bench — the bench runner's argument gate,
// aggregation, baseline and admission report.
import { runCli, trapExit } from "../../fixture.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCRIPT = resolve("script/check/persistence-bench.mjs");

/** The child-process seam: every spawned bench child (and the one git call
 *  that stamps the report) answers from this mock, so the runner's own logic
 *  is exercised without timing real benchmarks. */
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawnSync: spawn }));

let scratch = "";

/** One bench line in the exact shape the two perf suites print. */
const benchRow = (cadence: number, ratio: number, workload = ""): string =>
  `[persistence bench] ${workload === "" ? "" : `${workload} `}${cadence} patches/flush: old min ${(ratio * 2).toFixed(2)}ms | kernel min 2.00ms | ratio ${ratio.toFixed(3)}x`;

type ChildResult = { status: number; stdout: string; stderr: string };

type BenchReport = {
  head: string;
  processes: number;
  cadences: Record<
    string,
    {
      samples: number;
      ratio: number;
      median: number;
      oldMedian: number;
      kernelMedian: number;
    }
  >;
};

/** Answer every child call: bench children print `rows`, git prints `head`
 *  (or fails when `head` is null). */
const seedChildren = (rows: string[], head: string | null = "abc1234"): void => {
  spawn.mockImplementation((command: string): ChildResult => {
    if (command === "git") {
      return head === null
        ? { status: 1, stdout: "", stderr: "no git" }
        : { status: 0, stdout: `${head}\n`, stderr: "" };
    }
    return { status: 0, stdout: rows.join("\n"), stderr: "" };
  });
};

/** Run the CLI entry with the given arguments and the real script path, so the
 *  direct-launch guard sees a match. */
const run = (argv: string[]) =>
  runCli("#script/check/persistence-bench.mjs", ["node", SCRIPT, ...argv]);

/** The parsed report the runner printed as its first JSON block. */
const reportOf = (log: { mock: { calls: unknown[][] } }): BenchReport => {
  const line = log.mock.calls
    .map(call => call[0])
    .find((arg): arg is string => typeof arg === "string" && arg.startsWith("{"));
  return JSON.parse(line!) as BenchReport;
};

const writeBaseline = (value: unknown): string => {
  const path = join(scratch, "baseline.json");
  writeFileSync(path, JSON.stringify(value));
  return path;
};

describe("persistence-bench CLI", () => {
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "persistence-bench-"));
    spawn.mockReset();
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("prints usage and exits 0 for --help", async () => {
    const exit = trapExit();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(run(["--help"])).rejects.toThrow("exit:0");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("--processes <n>"));
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("refuses a non-numeric process count before running anything", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(run(["--processes", "abc"])).rejects.toThrow("exit:2");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("--processes needs a positive integer"),
    );
    expect(exit).toHaveBeenCalledWith(2);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("refuses --release with fewer than eight processes", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(run(["--release", "--processes", "4"])).rejects.toThrow("exit:2");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("--release needs at least 8 processes"),
    );
    expect(exit).toHaveBeenCalledWith(2);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("aggregates per-cadence medians across processes and reports them", async () => {
    seedChildren([benchRow(1, 0.5), benchRow(10, 2), benchRow(1, 0.5, "path")]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await run(["--processes", "2"]);

    const report = reportOf(log);
    expect(report.head).toBe("abc1234");
    expect(report.processes).toBe(2);
    expect(report.cadences["1"]).toMatchObject({
      samples: 2,
      ratio: 0.5,
      oldMedian: 1,
      kernelMedian: 2,
    });
    expect(Object.keys(report.cadences)).toHaveLength(3);
    expect(Object.keys(report.cadences)).toEqual(
      expect.arrayContaining(["1", "10", "path:1"]),
    );
  });

  it("reports an unknown head when git cannot answer", async () => {
    seedChildren([benchRow(1, 0.5)], null);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await run(["--processes", "2"]);
    expect(reportOf(log).head).toBe("unknown");
  });

  it("refuses to report a distribution from unusable children", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    spawn.mockReturnValue({ status: 1, stdout: "", stderr: "crashed" });
    await expect(run(["--processes", "2"])).rejects.toThrow("exit:0");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("only 0 usable process(es)"),
    );
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("counts a child with no parsable bench row as unusable", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    spawn.mockReturnValue({ status: 0, stdout: "noise", stderr: "" });
    await expect(run(["--processes", "2"])).rejects.toThrow("exit:0");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("produced no bench rows"),
    );
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("saves the report as an admission baseline", async () => {
    seedChildren([benchRow(1000, 0.8)]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const path = join(scratch, "saved", "baseline.json");
    await run(["--processes", "2", "--save-baseline", path]);

    const saved = JSON.parse(readFileSync(path, "utf8")) as BenchReport;
    expect(saved.processes).toBe(2);
    expect(saved.cadences["1000"].ratio).toBe(0.8);
  });

  it("passes release admission when every row stays above its bar", async () => {
    seedChildren([benchRow(1, 1), benchRow(1000, 1)]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const baseline = writeBaseline({
      cadences: { "1": { ratio: 1 }, "1000": { ratio: 1 } },
    });
    await run(["--processes", "8", "--release", "--baseline", baseline]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("(bar 85%) OK"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("(bar 90%) OK"));
  });

  it("fails release admission when a row falls below its bar", async () => {
    const exit = trapExit();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    seedChildren([benchRow(1, 0.5)]);
    const baseline = writeBaseline({ cadences: { "1": { ratio: 1 } } });
    await expect(
      run(["--processes", "8", "--release", "--baseline", baseline]),
    ).rejects.toThrow("exit:1");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("BELOW"));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("fails release admission on a row with too few samples", async () => {
    const exit = trapExit();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Two of eight children carry the row: the median is not admission evidence.
    let count = 0;
    spawn.mockImplementation((command: string): ChildResult =>
      command === "git"
        ? { status: 0, stdout: "abc1234\n", stderr: "" }
        : {
            status: 0,
            stdout: count++ < 2 ? benchRow(1, 1) : benchRow(10, 1),
            stderr: "",
          },
    );
    const baseline = writeBaseline({
      cadences: { "1": { ratio: 1 }, "10": { ratio: 1 } },
    });
    await expect(
      run(["--processes", "8", "--release", "--baseline", baseline]),
    ).rejects.toThrow("exit:1");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("need 8 for release"));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("reports a baseline row this run lost and a current row with no baseline", async () => {
    const exit = trapExit();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    seedChildren([benchRow(1, 1), benchRow(10, 1)]);
    const baseline = writeBaseline({
      cadences: { "1": { ratio: 1 }, "100": { ratio: 1 } },
    });
    await expect(
      run(["--processes", "8", "--release", "--baseline", baseline]),
    ).rejects.toThrow("exit:1");
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("100: no sample this run"),
    );
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("10: no baseline sample (skip)"),
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("refuses a baseline with rows from the pre-aggregation format", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    seedChildren([benchRow(1, 1), benchRow(10, 1)]);
    // A mixed baseline: the first row looks current, the second is stale.
    const baseline = writeBaseline({
      cadences: { "1": { ratio: 1 }, "10": { median: 1 } },
    });
    await expect(
      run(["--processes", "8", "--release", "--baseline", baseline]),
    ).rejects.toThrow("exit:2");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("predates the aggregated ratio for 10"),
    );
    expect(exit).toHaveBeenCalledWith(2);
  });

  it("refuses a missing baseline file", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    seedChildren([benchRow(1, 1)]);
    await expect(
      run([
        "--processes",
        "8",
        "--release",
        "--baseline",
        join(scratch, "absent.json"),
      ]),
    ).rejects.toThrow("exit:2");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("baseline not found"));
    expect(exit).toHaveBeenCalledWith(2);
  });

  it("takes the middle sample when a row has an odd count", async () => {
    seedChildren([benchRow(1, 0.5)]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await run(["--processes", "1"]);
    expect(reportOf(log).cadences["1"].median).toBe(0.5);
  });

  it("exits 2 when release admission has no usable process", async () => {
    const exit = trapExit();
    vi.spyOn(console, "error").mockImplementation(() => {});
    spawn.mockReturnValue({ status: 1, stdout: "", stderr: "crashed" });
    await expect(run(["--processes", "8", "--release"])).rejects.toThrow("exit:2");
    expect(exit).toHaveBeenCalledWith(2);
  });

  it("keeps a report-only run alive on a missing or stale baseline", async () => {
    const exit = trapExit();
    seedChildren([benchRow(1, 1)]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      run(["--processes", "2", "--baseline", join(scratch, "absent.json")]),
    ).rejects.toThrow("exit:0");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("baseline not found"));

    const stale = writeBaseline({ cadences: { "1": { median: 1 } } });
    await expect(run(["--processes", "2", "--baseline", stale])).rejects.toThrow(
      "exit:0",
    );
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("skips every row of a baseline that carries no cadences", async () => {
    seedChildren([benchRow(1, 1)]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const baseline = writeBaseline({});
    await run(["--processes", "2", "--baseline", baseline]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("no baseline sample (skip)"),
    );
  });
});
