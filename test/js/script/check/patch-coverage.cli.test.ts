// test/js/script/check/patch-coverage.cli.test.ts - the patch-coverage entry aspects: argument parsing, the help path, and the CLI against a real throwaway git repo.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  main,
  parseArgs,
  readPatchTarget,
  runCli,
} from "#script/check/patch-coverage.mjs";

describe("parseArgs", () => {
  it("sets help for --help and -h", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("parses the value options", () => {
    const opts = parseArgs([
      "--base=origin/dev",
      "--threshold=0.9",
      "--coverage=coverage/x.json",
      "--cwd=/tmp/repo",
    ]);
    expect(opts.base).toBe("origin/dev");
    expect(opts.threshold).toBe(0.9);
    expect(opts.coverage).toBe("coverage/x.json");
    expect(opts.cwd).toBe("/tmp/repo");
    expect(opts.help).toBe(false);
  });

  it("warns on an unknown arg but keeps going", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const opts = parseArgs(["--base=origin/main", "--bogus"]);
      expect(opts.base).toBe("origin/main");
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });

  it("uses the default threshold when the parsed value is not finite", () => {
    // `Number.isFinite(opts.threshold)` false side in main: a NaN threshold
    // (e.g. --threshold=abc) falls back to the default.
    const opts = parseArgs(["--threshold=abc"]);
    expect(Number.isFinite(opts.threshold)).toBe(false);
  });
});

describe("readPatchTarget", () => {
  it("reads the patch target from the checkout's codecov.yaml", () => {
    expect(readPatchTarget(process.cwd())).toBe(0.95);
  });

  it("throws when codecov.yaml is absent or has no patch target", () => {
    const dir = mkdtempSync(join(tmpdir(), "patch-target-"));
    try {
      expect(() => readPatchTarget(dir)).toThrow();
      writeFileSync(
        join(dir, "codecov.yaml"),
        "coverage:\n  status:\n    project:\n      default:\n        target: 95%\n",
      );
      expect(() => readPatchTarget(dir)).toThrow(
        /coverage\.status\.patch\.default\.target/,
      );
      writeFileSync(
        join(dir, "codecov.yaml"),
        "coverage:\n  status:\n    project:\n      default:\n        target: 95%\n        threshold: 2%\n    patch:\n      default:\n        target: 90%\n",
      );
      expect(readPatchTarget(dir)).toBe(0.9);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps no hardcoded fallback in the source", () => {
    const src = readFileSync(
      resolve(process.cwd(), "script/check/patch-coverage.mjs"),
      "utf8",
    );
    expect(src).not.toMatch(/0\.95/);
  });
});

describe("printHelp / help path", () => {
  it("main returns 0 and prints help when opts.help is set", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(parseArgs(["--help"]));
      expect(code).toBe(0);
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe("main (CLI, real throwaway git repo)", () => {
  const repo = mkdtempSync(join(tmpdir(), "patch-cov-"));
  const git = (args: string[], cwd = repo) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  let baseRef;
  try {
    git(["init", "-q"]);
    writeFileSync(
      join(repo, "codecov.yaml"),
      "coverage:\n  status:\n    project:\n      default:\n        target: 95%\n        threshold: 2%\n    patch:\n      default:\n        target: 95%\n",
    );
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    writeFileSync(join(repo, "x.ts"), "const a = 1;\n");
    git(["add", "x.ts"]);
    git(["commit", "-q", "-m", "base"]);
    baseRef = git(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(repo, "x.ts"), "const a = 1;\nconst b = 2;\n");
    git(["add", "x.ts"]);
    git(["commit", "-q", "-m", "change"]);
    // coverage: the added line 2 is uncovered
    mkdirSync(join(repo, "coverage"));
    const cov = {
      [join(repo, "x.ts").replace(/\\/g, "/")]: {
        statementMap: {
          "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
          "1": { start: { line: 2, column: 0 }, end: { line: 2, column: 0 } },
        },
        s: { "0": 1, "1": 0 },
        branchMap: {},
        b: {},
      },
    };
    writeFileSync(join(repo, "coverage", "coverage-final.json"), JSON.stringify(cov));
  } catch {
    // git may be unavailable in a bare test env; let the tests skip below.
    baseRef = "";
  }

  it("exits 1 when the patch is below threshold, listing missing lines", () => {
    if (!baseRef) return;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("0.0% patch");
      expect(out).toContain("x.ts: uncovered added lines 2");
      expect(out).toContain("FAIL");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("exits 0 when the patch meets the threshold", () => {
    if (!baseRef) return;
    const covPath = join(repo, "coverage", "coverage-final.json");
    const cov = JSON.parse(readFileSync(covPath, "utf8"));
    cov[Object.keys(cov)[0]].s["1"] = 1; // cover line 2
    writeFileSync(covPath, JSON.stringify(cov));
    const code = main(
      parseArgs([
        `--cwd=${repo}`,
        `--base=${baseRef}`,
        "--threshold=0.95",
        "--coverage=coverage/coverage-final.json",
      ]),
    );
    expect(code).toBe(0);
  }, 30000);

  it("exits 2 when the coverage report is missing", () => {
    if (!baseRef) return;
    const code = main(
      parseArgs([
        `--cwd=${repo}`,
        `--base=${baseRef}`,
        "--coverage=coverage/nope.json",
      ]),
    );
    expect(code).toBe(2);
  }, 30000);

  it("exits 0 on an empty patch (no diff against base)", () => {
    if (!baseRef) return;
    // HEAD already has the change; diffing HEAD against itself is empty.
    const code = main(
      parseArgs([
        `--cwd=${repo}`,
        "--base=HEAD",
        "--coverage=coverage/coverage-final.json",
      ]),
    );
    expect(code).toBe(0);
  }, 30000);

  it("falls back to lcov.info when coverage-final.json is absent", () => {
    if (!baseRef) return;
    // reset line 2 uncovered, drop the json, write lcov.info instead
    const covPath = join(repo, "coverage", "coverage-final.json");
    const cov = JSON.parse(readFileSync(covPath, "utf8"));
    cov[Object.keys(cov)[0]].s["1"] = 0;
    writeFileSync(covPath, JSON.stringify(cov));
    rmSync(covPath, { force: true });
    const lcov = [
      `SF:${join(repo, "x.ts").replace(/\\/g, "/")}`,
      "DA:1,1",
      "DA:2,0",
      "end_of_record",
    ].join("\n");
    writeFileSync(join(repo, "coverage", "lcov.info"), lcov);
    const code = main(
      parseArgs([
        `--cwd=${repo}`,
        `--base=${baseRef}`,
        "--threshold=0.95",
        "--coverage=coverage/coverage-final.json", // absent -> lcov fallback
      ]),
    );
    expect(code).toBe(1);
  }, 30000);

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });
});

describe("main CLI error paths", () => {
  const repo = mkdtempSync(join(tmpdir(), "patch-cov-err-"));
  const git = (args: string[], cwd = repo) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  let baseRef = "";
  try {
    git(["init", "-q"]);
    writeFileSync(
      join(repo, "codecov.yaml"),
      "coverage:\n  status:\n    project:\n      default:\n        target: 95%\n        threshold: 2%\n    patch:\n      default:\n        target: 95%\n",
    );
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    writeFileSync(join(repo, "x.ts"), "const a = 1;\n");
    git(["add", "x.ts"]);
    git(["commit", "-q", "-m", "base"]);
    baseRef = git(["rev-parse", "HEAD"]).trim();
  } catch {
    baseRef = "";
  }

  it("fails a changed file with no coverage record instead of skipping it", () => {
    if (!baseRef) return;
    // x.ts is covered; a second changed file has no coverage entry.
    writeFileSync(join(repo, "x.ts"), "const a = 1;\nconst b = 2;\n");
    writeFileSync(join(repo, "other.ts"), "const c = 3;\n");
    writeFileSync(join(repo, "other2.ts"), "const d = 4;\nconst e = 5;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "change"]);
    mkdirSync(join(repo, "coverage"));
    const cov = {
      [join(repo, "x.ts").replace(/\\/g, "/")]: {
        statementMap: {
          "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
          "1": { start: { line: 2, column: 0 }, end: { line: 2, column: 0 } },
        },
        s: { "0": 1, "1": 1 },
        branchMap: {},
        b: {},
      },
    };
    writeFileSync(join(repo, "coverage", "coverage-final.json"), JSON.stringify(cov));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      // No record means the file cannot be proven covered: it is a miss, not
      // a skip. x.ts alone is 100%, so a green result here would be the bug.
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("other.ts: not in the coverage report");
      // Two added lines exercise the plural form of the same message.
      expect(out).toContain("other2.ts: not in the coverage report");
      expect(out).toContain("FAIL");
    } finally {
      log.mockRestore();
    }
    // Remove other.ts again: later tests in this describe diff baseRef..HEAD
    // and must not inherit this no-coverage file.
    rmSync(join(repo, "other.ts"));
    rmSync(join(repo, "other2.ts"));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "drop unmeasured files"]);
  }, 30000);

  it("skips a codecov-ignored path instead of failing it", () => {
    if (!baseRef) return;
    // test/** is in codecov.yaml coverage.ignore: codecov does not score it,
    // so a test file with no coverage record is a visible skip, not a miss.
    writeFileSync(
      join(repo, "codecov.yaml"),
      'coverage:\n  ignore:\n    - "test/**"\n  status:\n    project:\n      default:\n        target: 95%\n        threshold: 2%\n    patch:\n      default:\n        target: 95%\n',
    );
    mkdirSync(join(repo, "test"), { recursive: true });
    writeFileSync(join(repo, "test", "helper.ts"), "const t = 1;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "add ignored test helper"]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(0);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("test/helper.ts: skipped: ignored by codecov.yaml");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("returns 2 when git diff fails (bad base)", () => {
    if (!baseRef) return;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          "--base=no-such-ref",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(2);
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  }, 30000);

  it("defaults to the 95% threshold when the parsed value is not finite", () => {
    if (!baseRef) return;
    // Reset x.ts line 2 uncovered (the no-record test above set it covered).
    const covPath = join(repo, "coverage", "coverage-final.json");
    const cov = JSON.parse(readFileSync(covPath, "utf8"));
    const key = Object.keys(cov)[0];
    cov[key].s["1"] = 0;
    writeFileSync(covPath, JSON.stringify(cov));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      // --threshold=abc parses to NaN -> main falls back to readPatchTarget
      // (0.95), and the still-uncovered added line 2 fails the check.
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=abc",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("below 95.0%");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("pluralizes uncovered and partial FAIL counts", () => {
    if (!baseRef) return;
    // Grow x.ts to three lines and commit, so the diff against baseRef adds
    // lines 2 and 3; both are left uncovered -> "2 added lines not covered".
    writeFileSync(join(repo, "x.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "grow to 3 lines"]);
    const covPath = join(repo, "coverage", "coverage-final.json");
    const cov = JSON.parse(readFileSync(covPath, "utf8"));
    const key = Object.keys(cov)[0];
    cov[key].s["1"] = 0; // line 2 uncovered
    cov[key].statementMap["2"] = {
      start: { line: 3, column: 0 },
      end: { line: 3, column: 0 },
    };
    cov[key].s["2"] = 0; // line 3 uncovered
    writeFileSync(covPath, JSON.stringify(cov));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("2 added lines not covered");

      // The same two added lines can instead be statement-covered but carry
      // untaken branches. The FAIL summary must pluralize that partial count.
      cov[key].s["1"] = 1;
      cov[key].s["2"] = 1;
      cov[key].branchMap = {
        "0": { line: 2, locations: [{}, {}] },
        "1": { line: 3, locations: [{}, {}] },
      };
      cov[key].b = { "0": [1, 0], "1": [1, 0] };
      writeFileSync(covPath, JSON.stringify(cov));
      const partialCode = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(partialCode).toBe(1);
      const partialOut = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(partialOut).toContain("0 added lines not covered plus 2 partial lines");
    } finally {
      log.mockRestore();
    }
    // Restore x.ts to 2 lines (line 2 covered) so later tests in this describe
    // see the original diff (only line 2 added) and pass.
    writeFileSync(join(repo, "x.ts"), "const a = 1;\nconst b = 2;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "restore to 2 lines"]);
    const covPath2 = join(repo, "coverage", "coverage-final.json");
    const cov2 = JSON.parse(readFileSync(covPath2, "utf8"));
    const key2 = Object.keys(cov2)[0];
    delete cov2[key2].statementMap["2"];
    delete cov2[key2].s["2"];
    cov2[key2].s["1"] = 1;
    writeFileSync(covPath2, JSON.stringify(cov2));
  }, 30000);

  it("prints a branch-partial line when an added line has an untaken target", () => {
    if (!baseRef) return;
    const covPath = join(repo, "coverage", "coverage-final.json");
    const cov = JSON.parse(readFileSync(covPath, "utf8"));
    const key = Object.keys(cov)[0];
    cov[key].branchMap = {
      "0": { line: 2, locations: [{}, {}] },
    };
    cov[key].b = { "0": [1, 0] };
    writeFileSync(covPath, JSON.stringify(cov));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      // A partial (untaken-branch) line counts as not fully hit, so the
      // patch now fails — matching codecov's hit/(hit+miss+partial) metric.
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("branch partial");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("runCli runs main only when entry matches the module URL", () => {
    if (!baseRef) return;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      runCli(
        [`--cwd=${repo}`, "--base=HEAD", "--coverage=coverage/coverage-final.json"],
        resolve("script/check/patch-coverage.mjs"),
        resolve("script/check/patch-coverage.mjs"),
      );
      runCli(
        [`--cwd=${repo}`, "--base=HEAD"],
        "/some/other/entry.mjs",
        resolve("script/check/patch-coverage.mjs"),
      );
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  }, 30000);

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });
});

describe("main without codecov.yaml", () => {
  const repo = mkdtempSync(join(tmpdir(), "patch-cov-noconfig-"));
  const git = (args: string[], cwd = repo) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  let baseRef = "";
  try {
    git(["init", "-q"]);
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    writeFileSync(join(repo, "x.ts"), "const a = 1;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "base"]);
    baseRef = git(["rev-parse", "HEAD"]).trim();
  } catch {
    baseRef = "";
  }

  it("scores every source strictly when there is no ignore list", () => {
    if (!baseRef) return;
    // No codecov.yaml: readIgnoreGlobs returns [] and nothing is skipped.
    writeFileSync(join(repo, "x.ts"), "const a = 1;\nconst b = 2;\n");
    mkdirSync(join(repo, "test"), { recursive: true });
    writeFileSync(join(repo, "test", "helper.ts"), "const t = 1;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "change"]);
    mkdirSync(join(repo, "coverage"));
    const cov = {
      [join(repo, "x.ts").replace(/\\/g, "/")]: {
        statementMap: {
          "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
          "1": { start: { line: 2, column: 0 }, end: { line: 2, column: 0 } },
        },
        s: { "0": 1, "1": 1 },
        branchMap: {},
        b: {},
      },
    };
    writeFileSync(join(repo, "coverage", "coverage-final.json"), JSON.stringify(cov));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      // Without the ignore list the unmeasured test file cannot look green.
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("test/helper.ts: not in the coverage report");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });
});
describe("scope CLI tests (Python scored, JS counted, mixed)", () => {
  const repo = mkdtempSync(join(tmpdir(), "patch-cov-scope-"));
  const git = (args: string[], cwd = repo) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  let baseRef = "";
  try {
    git(["init", "-q"]);
    writeFileSync(
      join(repo, "codecov.yaml"),
      "coverage:\n  status:\n    project:\n      default:\n        target: 95%\n        threshold: 2%\n    patch:\n      default:\n        target: 95%\n",
    );
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    writeFileSync(join(repo, "src.ts"), "const a = 1;\n");
    writeFileSync(join(repo, "src.py"), "def f():\n    pass\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "base"]);
    baseRef = git(["rev-parse", "HEAD"]).trim();
  } catch {
    baseRef = "";
  }

  const writeJsCov = (covPath: string, line2Covered: boolean) => {
    const cov = {
      [join(repo, "src.ts").replace(/\\/g, "/")]: {
        statementMap: {
          "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
          "1": { start: { line: 2, column: 0 }, end: { line: 2, column: 0 } },
        },
        s: { "0": 1, "1": line2Covered ? 1 : 0 },
        branchMap: {},
        b: {},
      },
    };
    writeFileSync(covPath, JSON.stringify(cov));
  };

  // A minimal Cobertura XML that reports src.py: line 1 covered, line 2
  // covered/uncovered per the flag (the "return" body line).
  const writePyCov = (covPath: string, line2Covered: boolean) => {
    const xml = [
      '<?xml version="1.0" ?>',
      "<coverage>",
      "<sources>",
      `<source>${join(repo).replace(/\\/g, "/")}</source>`,
      "</sources>",
      '<package name=".">',
      "<classes>",
      '<class name="src.py" filename="src.py">',
      "<lines>",
      '<line number="1" hits="1"/>',
      `<line number="2" hits="${line2Covered ? 1 : 0}"/>`,
      "</lines>",
      "</class>",
      "</classes>",
      "</package>",
      "</coverage>",
    ].join("\n");
    writeFileSync(covPath, xml);
  };

  it("scores a pure Python change against the Cobertura report", () => {
    if (!baseRef) return;
    writeFileSync(join(repo, "src.py"), "def f():\n    return 1\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "python-only-covered"]);
    mkdirSync(join(repo, "coverage"));
    writeFileSync(join(repo, "coverage", "coverage-final.json"), "{}");
    writePyCov(join(repo, "coverage.xml"), true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
          "--py-coverage=coverage.xml",
        ]),
      );
      expect(code).toBe(0);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("Python: 100.0% patch");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("fails a pure Python change with an uncovered added line", () => {
    if (!baseRef) return;
    writeFileSync(join(repo, "src.py"), "def f():\n    return 2\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "python-only-uncovered"]);
    writePyCov(join(repo, "coverage.xml"), false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
          "--py-coverage=coverage.xml",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("Python FAIL");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("fails on a mixed change when the JS side is uncovered, listing JS lines", () => {
    if (!baseRef) return;
    writeFileSync(join(repo, "src.py"), "def f():\n    return 2\n");
    writeFileSync(join(repo, "src.ts"), "const a = 1;\nconst b = 2;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "mixed"]);
    const covPath = join(repo, "coverage", "coverage-final.json");
    writeJsCov(covPath, false);
    writePyCov(join(repo, "coverage.xml"), true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
          "--py-coverage=coverage.xml",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("src.ts: uncovered added lines 2");
      expect(out).toContain("JS FAIL");
    } finally {
      log.mockRestore();
    }
  }, 30000);
  it("fails on a mixed change when the Python side is uncovered, listing Python lines", () => {
    if (!baseRef) return;
    // Commit a mixed change where JS is fully covered but Python is not.
    writeFileSync(join(repo, "src.ts"), "const a = 1;\nconst b = 2;\n");
    writeFileSync(join(repo, "src.py"), "def f():\n    return 3\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "mixed-python-fail"]);
    const covPath = join(repo, "coverage", "coverage-final.json");
    mkdirSync(join(repo, "coverage"), { recursive: true });
    writeJsCov(covPath, true);
    writePyCov(join(repo, "coverage.xml"), false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
          "--py-coverage=coverage.xml",
        ]),
      );
      expect(code).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("src.py: uncovered added lines 2");
      expect(out).toContain("Python FAIL");
      // The JS side is fine, so it must not be reported as failing.
      expect(out).not.toContain("JS FAIL");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("skips a non-JS non-Python file with the generic message", () => {
    if (!baseRef) return;
    const prevHead = git(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(repo, "README.md"), "# readme\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "readme-only"]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${prevHead}`,
          "--threshold=0.95",
          "--coverage=coverage/coverage-final.json",
        ]),
      );
      expect(code).toBe(0);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain(
        "README.md: skipped: not in a coverage report (excluded or non-code)",
      );
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("returns 2 when the Python coverage report is missing on a Python patch", () => {
    if (!baseRef) return;
    writeFileSync(join(repo, "src.py"), "def f():\n    return 1\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "py-no-report"]);
    rmSync(join(repo, "coverage.xml"), { force: true });
    const code = main(
      parseArgs([
        `--cwd=${repo}`,
        `--base=${baseRef}`,
        "--threshold=0.95",
        "--coverage=coverage/coverage-final.json",
        "--py-coverage=coverage.xml",
      ]),
    );
    expect(code).toBe(2);
  }, 30000);

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });
});
