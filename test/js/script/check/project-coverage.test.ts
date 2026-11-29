// test/js/script/check/project-coverage — codecov project status mirror.
//
// The rule: codecov.yaml scores project coverage with target 95% and a 2pp
// threshold, so a total at or above 93% still passes. A local check must use
// the same numbers on the reports `make test` writes, or a PR that changes no
// new lines can look green locally and fail only after upload. Pure functions
// keep the boundaries and the ignore rules testable without a full test run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  computeProject,
  formatReport,
  globToRegExp,
  main,
  mergeCoverage,
  parseArgs,
  parseCodecovConfig,
  parsePercent,
  roundPct,
  statusFor,
} from "#script/check/project-coverage.mjs";

const lines = (...pairs: number[][]) =>
  new Map<number, string>(
    pairs.map(([n, state]) => [n, state === 1 ? "covered" : "uncovered"]),
  );

const mapOf = (file: string, lineStates: Map<number, string>) =>
  new Map<string, { lines: Map<number, string>; partials: unknown[] }>([
    [file, { lines: lineStates, partials: [] }],
  ]);

describe("parseCodecovConfig", () => {
  it("reads project target, threshold and ignore globs from codecov.yaml", () => {
    const cfg = parseCodecovConfig(
      [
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
      ].join("\n"),
    );
    expect(cfg.target).toBe(95);
    expect(cfg.threshold).toBe(2);
    expect(cfg.ignore).toEqual(["foliplus/css/**", "test/**"]);
  });

  it("returns null for a non-numeric percent and skips non-key YAML lines", () => {
    expect(parsePercent("auto")).toBeNull();
    const cfg = parseCodecovConfig(["- stray", "coverage:", "  key:", ""].join("\n"));
    expect(cfg.target).toBeNull();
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

  it("treats a single star as one segment and escapes regex punctuation", () => {
    expect(globToRegExp("test/*.ts").test("test/a.ts")).toBe(true);
    expect(globToRegExp("test/*.ts").test("test/nested/a.ts")).toBe(false);
    expect(globToRegExp("a.b/**").test("a.b/x")).toBe(true);
    expect(globToRegExp("a.b/**").test("axb/x")).toBe(false);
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

  it("keeps a covered line when a later side reports it uncovered", () => {
    const merged = mergeCoverage([
      mapOf("foliplus/js/a.ts", lines([1, 1])),
      mapOf("foliplus/js/a.ts", lines([1, 0])),
    ]);
    expect(merged.get("foliplus/js/a.ts").lines.get(1)).toBe("covered");
  });
});

describe("statusFor and roundPct", () => {
  it("keeps an empty tree at zero percent and a failing verdict", () => {
    const result = computeProject();
    expect(result.pct).toBe(0);
    expect(result.status.ok).toBe(false);
  });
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
      maps: [
        mapOf(
          "foliplus/js/a.ts",
          lines(...Array.from({ length: 100 }, (_, i) => [i + 1, i < 94 ? 1 : 0])),
        ),
      ],
      config: cfg,
    });
    expect(result.pct).toBe(94);
    expect(result.delta).toBe(-1);
    expect(result.toFloor).toBe(1);
    expect(result.status.ok).toBe(true);
    expect(result.status.reason).toBe("within threshold");
  });

  it("fails a 96% to 92% drop, the sample where the threshold stops helping", () => {
    const make = (covered: number) =>
      mapOf(
        "foliplus/js/a.ts",
        lines(...Array.from({ length: 100 }, (_, i) => [i + 1, i < covered ? 1 : 0])),
      );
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
    expect(formatReport(result, []).join("\n")).toContain("reports: none");
  });

  it("parses overrides and rejects unknown flags", () => {
    expect(
      parseArgs(["--config=x.yaml", "--js=a.info", "--py=b.xml", "--cwd=/tmp/x"]),
    ).toMatchObject({
      config: "x.yaml",
      js: "a.info",
      py: "b.xml",
      cwd: "/tmp/x",
    });
    expect(() => parseArgs(["--bogus"])).toThrow(/unknown option/);
  });
});

describe("main", () => {
  const lcov = (covered: number) =>
    [
      "SF:foliplus/js/a.ts",
      ...Array.from({ length: 100 }, (_, i) => `DA:${i + 1},${i < covered ? 1 : 0}`),
      "end_of_record",
      "",
    ].join("\n");
  const config = [
    "coverage:",
    "  ignore:",
    '    - "test/**"',
    "  status:",
    "    project:",
    "      default:",
    "        target: 95%",
    "        threshold: 2%",
    "",
  ].join("\n");
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), "project-cov-"));
    mkdirSync(join(dir, "coverage"));
    writeFileSync(join(dir, "codecov.yaml"), config);
    return dir;
  };
  const capture = (dir: string) => {
    const lines: string[] = [];
    const opts = parseArgs([
      `--cwd=${dir}`,
      "--js=coverage/lcov.info",
      `--py=${join(dir, "none.xml")}`,
    ]);
    return { opts, lines };
  };

  it("passes at 96% and fails at 92%, the threshold boundary sample", () => {
    const dir = setup();
    try {
      const { opts, lines } = capture(dir);
      writeFileSync(join(dir, "coverage/lcov.info"), lcov(96));
      expect(main(opts, { log: (line: string) => lines.push(line) })).toBe(0);
      expect(lines.join("\n")).toContain("96.00%");
      expect(lines.join("\n")).toContain("PASS");
      lines.length = 0;
      writeFileSync(join(dir, "coverage/lcov.info"), lcov(92));
      expect(main(opts, { log: (line: string) => lines.push(line) })).toBe(1);
      expect(lines.join("\n")).toContain("92.00%");
      expect(lines.join("\n")).toContain("FAIL");
      expect(lines.join("\n")).toContain("below floor");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("combines the JS and Python reports when both exist", () => {
    const dir = setup();
    try {
      mkdirSync(join(dir, "foliplus"));
      writeFileSync(join(dir, "foliplus/a.py"), "x = 1\n");
      writeFileSync(
        join(dir, "coverage/lcov.info"),
        ["SF:foliplus/js/a.ts", "DA:1,1", "DA:2,0", "end_of_record", ""].join("\n"),
      );
      writeFileSync(
        join(dir, "coverage.xml"),
        [
          "<coverage>",
          "<sources><source>.</source></sources>",
          "<packages>",
          "<package>",
          "<classes>",
          '<class filename="foliplus/a.py">',
          "<lines>",
          '<line number="1" hits="1"/>',
          '<line number="2" hits="0"/>',
          "</lines>",
          "</class>",
          "</classes>",
          "</package>",
          "</packages>",
          "</coverage>",
          "",
        ].join("\n"),
      );
      const lines: string[] = [];
      const opts = parseArgs([
        `--cwd=${dir}`,
        "--js=coverage/lcov.info",
        "--py=coverage.xml",
      ]);
      expect(main(opts, { log: (line: string) => lines.push(line) })).toBe(1);
      expect(lines.join("\n")).toContain("50.00% (2/4 lines)");
      expect(lines.join("\n")).toContain("coverage.xml");
      expect(lines.join("\n")).not.toContain("partial scope");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies CLI overrides and warns on a partial report set", () => {
    const dir = setup();
    try {
      writeFileSync(join(dir, "coverage/lcov.info"), lcov(92));
      const lines: string[] = [];
      const opts = parseArgs([
        `--cwd=${dir}`,
        "--js=coverage/lcov.info",
        "--py=missing.xml",
        "--target=90",
        "--threshold=0",
      ]);
      expect(main(opts, { log: (line: string) => lines.push(line) })).toBe(0);
      expect(lines.join("\n")).toContain("partial scope");
      expect(lines.join("\n")).toContain("target 90%");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 2 for a missing config, missing reports, and prints help", () => {
    const dir = setup();
    try {
      const lines: string[] = [];
      const missingConfig = parseArgs([`--cwd=${dir}`, "--config=missing.yaml"]);
      expect(main(missingConfig, { log: (line: string) => lines.push(line) })).toBe(2);
      expect(lines.join("\n")).toContain("config not found");
      lines.length = 0;
      const noReport = parseArgs([`--cwd=${dir}`, "--py=missing.xml"]);
      expect(main(noReport, { log: (line: string) => lines.push(line) })).toBe(2);
      expect(lines.join("\n")).toContain("no coverage report found");
      lines.length = 0;
      expect(
        main(parseArgs(["--help"]), { log: (line: string) => lines.push(line) }),
      ).toBe(0);
      expect(lines.join("\n")).toContain("usage:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI boundary branches", () => {
  it("rejects a bare token and a flag without a value", () => {
    expect(() => parseArgs(["bogus"])).toThrow(/unknown option/);
    expect(() => parseArgs(["--js"])).toThrow(/needs a value/);
    expect(parseArgs(["--threshold=2"]).threshold).toBe(2);
  });

  it("reads an istanbul JSON report and uses the default deps", () => {
    const dir = mkdtempSync(join(tmpdir(), "project-cov-json-"));
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      mkdirSync(join(dir, "coverage"));
      mkdirSync(join(dir, "foliplus/js"), { recursive: true });
      writeFileSync(join(dir, "foliplus/js/a.ts"), "export const a = 1;\n");
      writeFileSync(
        join(dir, "codecov.yaml"),
        [
          "coverage:",
          "  status:",
          "    project:",
          "      default:",
          "        target: 95%",
          "        threshold: 2%",
          "",
        ].join("\n"),
      );
      const file = join(dir, "foliplus/js/a.ts");
      writeFileSync(
        join(dir, "coverage/coverage-final.json"),
        JSON.stringify({
          [file]: {
            statementMap: { 0: { start: { line: 1 }, end: { line: 1 } } },
            s: { 0: 1 },
            branchMap: {},
            b: {},
          },
        }),
      );
      const opts = parseArgs([`--cwd=${dir}`, "--py=missing.xml"]);
      expect(main(opts)).toBe(0);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining("100.00%"));
    } finally {
      spy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes a Python-only total and names the missing JS side", () => {
    const dir = mkdtempSync(join(tmpdir(), "project-cov-py-"));
    try {
      mkdirSync(join(dir, "foliplus"));
      writeFileSync(join(dir, "foliplus/a.py"), "x = 1\n");
      writeFileSync(
        join(dir, "codecov.yaml"),
        [
          "coverage:",
          "  status:",
          "    project:",
          "      default:",
          "        target: 95%",
          "        threshold: 2%",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "coverage.xml"),
        [
          "<coverage>",
          "<sources><source>.</source></sources>",
          "<packages>",
          "<package>",
          "<classes>",
          '<class filename="foliplus/a.py">',
          "<lines>",
          '<line number="1" hits="1"/>',
          "</lines>",
          "</class>",
          "</classes>",
          "</package>",
          "</packages>",
          "</coverage>",
          "",
        ].join("\n"),
      );
      const lines: string[] = [];
      const opts = parseArgs([
        `--cwd=${dir}`,
        "--js=missing.info",
        "--py=coverage.xml",
      ]);
      expect(main(opts, { log: (line: string) => lines.push(line) })).toBe(0);
      expect(lines.join("\n")).toContain("JS report missing");
      expect(lines.join("\n")).toContain("100.00%");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
