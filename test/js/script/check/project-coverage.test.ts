// test/js/script/check/project-coverage — codecov project status mirror.
//
// The rule: codecov.yaml scores project coverage with target 95% and a 2pp
// threshold, so a total at or above 93% still passes. A local check must use
// the same numbers on the reports `make test` writes, or a PR that changes no
// new lines can look green locally and fail only after upload. Pure functions
// keep the boundaries and the ignore rules testable without a full test run.
import { describe, expect, it } from "vitest";
import {
  computeProject,
  formatReport,
  globToRegExp,
  mergeCoverage,
  parseArgs,
  parseCodecovConfig,
  roundPct,
  statusFor,
} from "#script/check/project-coverage.mjs";

const lines = (...pairs) =>
  new Map(pairs.map(([n, state]) => [n, state === 1 ? "covered" : "uncovered"]));

const mapOf = (file, lineStates) => new Map([[file, { lines: lineStates, partials: [] }]]);

describe("parseCodecovConfig", () => {
  it("reads project target, threshold and ignore globs from codecov.yaml", () => {
    const cfg = parseCodecovConfig([
      "coverage:",
      "  ignore:",
      '    - "foliplus/css/**"',
      '    - "test/**"',
      "  status:",
      "    project:",
      "      default:",
      "        target: 95%",
      "        threshold: 2%",
      "    patch:",
      "      default:",
      "        target: 95%",
      "bundle_analysis:",
      "  status:",
      "    project:",
      "      default:",
      "        target: auto",
      "        threshold: 5%",
      "",
    ].join("\n"));
    expect(cfg.target).toBe(95);
    expect(cfg.threshold).toBe(2);
    expect(cfg.ignore).toEqual(["foliplus/css/**", "test/**"]);
  });

  it("accepts a bare number and leaves absent values null", () => {
    const cfg = parseCodecovConfig(
      [
        "coverage:",
        "  status:",
        "    project:",
        "      default:",
        "        target: 95",
        "",
      ].join("\n"),
    );
    expect(cfg.target).toBe(95);
    expect(cfg.threshold).toBeNull();
    expect(cfg.ignore).toEqual([]);
  });
});

describe("globToRegExp", () => {
  it("matches codecov ** globs without crossing arbitrary prefixes", () => {
    expect(globToRegExp("test/**").test("test/python/guard/a.py")).toBe(true);
    expect(globToRegExp("foliplus/css/**").test("foliplus/css/a.css")).toBe(true);
    expect(globToRegExp("foliplus/css/**").test("foliplus/js/a.ts")).toBe(false);
    expect(globToRegExp("test/**").test("foliplus/test/a.ts")).toBe(false);
  });
});

describe("mergeCoverage", () => {
  it("merges sides without double-counting and covered wins", () => {
    const merged = mergeCoverage([
      mapOf("foliplus/js/a.ts", lines([1, 1], [2, 0])),
      mapOf("foliplus/js/a.ts", lines([2, 1], [3, 0])),
      mapOf("foliplus/a.py", lines([1, 0])),
    ]);
    expect(merged.size).toBe(2);
    expect(merged.get("foliplus/js/a.ts").lines.get(1)).toBe("covered");
    expect(merged.get("foliplus/js/a.ts").lines.get(2)).toBe("covered");
    expect(merged.get("foliplus/js/a.ts").lines.get(3)).toBe("uncovered");
  });
});

describe("statusFor and roundPct", () => {
  it("rounds down to codecov precision", () => {
    expect(roundPct(95.999)).toBe(95.99);
    expect(roundPct(94.001)).toBe(94);
  });

  it("passes at the target, inside the threshold and at the floor", () => {
    expect(statusFor(95, 95, 2)).toEqual({ ok: true, reason: "target met" });
    expect(statusFor(96, 95, 2)).toEqual({ ok: true, reason: "target met" });
    expect(statusFor(94.99, 95, 2)).toEqual({ ok: true, reason: "within threshold" });
    expect(statusFor(93, 95, 2)).toEqual({ ok: true, reason: "within threshold" });
  });

  it("fails below the target minus threshold", () => {
    expect(statusFor(92.99, 95, 2)).toEqual({ ok: false, reason: "below floor" });
  });
});

describe("computeProject", () => {
  const cfg = { target: 95, threshold: 2, ignore: [] };

  it("drops ignored files before counting lines", () => {
    const result = computeProject({
      maps: [
        mapOf("test/js/a.test.ts", lines([1, 1])),
        mapOf("foliplus/js/a.ts", lines([1, 1], [2, 0])),
      ],
      config: { ...cfg, ignore: ["test/**"] },
    });
    expect(result.total).toBe(2);
    expect(result.covered).toBe(1);
    expect(result.ignored).toEqual(["test/js/a.test.ts"]);
  });

  it("reports the delta to target and the distance to the pass floor", () => {
    const result = computeProject({
      maps: [mapOf("foliplus/js/a.ts", lines(...Array.from({ length: 100 }, (_, i) => [i + 1, i < 94 ? 1 : 0])))],
      config: cfg,
    });
    expect(result.pct).toBe(94);
    expect(result.delta).toBe(-1);
    expect(result.toFloor).toBe(1);
    expect(result.status.ok).toBe(true);
    expect(result.status.reason).toBe("within threshold");
  });

  it("fails a 96% to 92% drop, the sample where the threshold stops helping", () => {
    const make = covered =>
      mapOf("foliplus/js/a.ts", lines(...Array.from({ length: 100 }, (_, i) => [i + 1, i < covered ? 1 : 0])));
    const before = computeProject({ maps: [make(96)], config: cfg });
    const after = computeProject({ maps: [make(92)], config: cfg });
    expect(before.pct).toBe(96);
    expect(before.status.ok).toBe(true);
    expect(after.pct).toBe(92);
    expect(after.status.ok).toBe(false);
  });
});

describe("formatReport and parseArgs", () => {
  it("prints PASS/FAIL with the delta and the reproducible files", () => {
    const result = computeProject({
      maps: [mapOf("foliplus/js/a.ts", lines([1, 1], [2, 0]))],
      config: { target: 95, threshold: 2, ignore: [] },
    });
    const out = formatReport(result, ["coverage/lcov.info", "coverage.xml"]);
    expect(out.join("\n")).toContain("FAIL");
    expect(out.join("\n")).toContain("50.00%");
    expect(out.join("\n")).toContain("coverage/lcov.info");
    expect(out.join("\n")).toContain("target 95%");
  });

  it("parses overrides and rejects unknown flags", () => {
    expect(parseArgs(["--config=x.yaml", "--js=a.info", "--py=b.xml", "--cwd=/tmp/x"])).toMatchObject({
      config: "x.yaml",
      js: "a.info",
      py: "b.xml",
      cwd: "/tmp/x",
    });
    expect(() => parseArgs(["--bogus"])).toThrow(/unknown option/);
  });
});
