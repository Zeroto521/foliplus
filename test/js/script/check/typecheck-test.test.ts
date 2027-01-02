// The test-program tsc output is the CI gate for test/js types. parseErrors
// groups the output, filterProduction decides which errors count: production
// lines are dropped (the root tsconfig owns them), everything else is gating.
// A regression here would silently swallow real test errors, so both are
// asserted directly, along with the main() shell that reports on them.
import { asDouble } from "#test/fixture.js";
import type { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { isEntry } from "#script/arg-parser.mjs";
import {
  PRODUCTION_PATH_RE,
  filterProduction,
  main,
  parseErrors,
  resolveRoot,
  runTsc,
} from "#script/check/typecheck-test.mjs";

const productionError =
  "foliplus/js/core/x.ts(1,1): error TS7006: Parameter 'p' implicitly has an 'any' type.";
const testError =
  "test/js/y.test.ts(1,1): error TS7005: Variable 'x' implicitly has an 'any' type.";

describe("parseErrors", () => {
  it("groups each error with its continuation lines", () => {
    const blocks = parseErrors(
      [
        "test/js/a.test.ts(1,2): error TS7005: Variable 'x' implicitly has an 'any' type.",
        "  Type 'T' is not assignable to type 'number'.",
        "test/js/b.test.ts(9,1): error TS2322: Type 'string' is not assignable to type 'number'.",
      ].join("\n"),
    );
    expect(blocks).toEqual([
      {
        path: "test/js/a.test.ts",
        lines: [
          "test/js/a.test.ts(1,2): error TS7005: Variable 'x' implicitly has an 'any' type.",
          "  Type 'T' is not assignable to type 'number'.",
        ],
      },
      {
        path: "test/js/b.test.ts",
        lines: [
          "test/js/b.test.ts(9,1): error TS2322: Type 'string' is not assignable to type 'number'.",
        ],
      },
    ]);
  });

  it("keeps a path-less config failure in the gate", () => {
    const blocks = parseErrors(
      "error TS5058: The specified path does not exist: 'test/js/tsconfig.json'.",
    );
    expect(blocks).toEqual([
      {
        path: "",
        lines: [
          "error TS5058: The specified path does not exist: 'test/js/tsconfig.json'.",
        ],
      },
    ]);
  });

  it("returns nothing for clean output", () => {
    expect(parseErrors("")).toEqual([]);
    expect(parseErrors("\n\n  \n")).toEqual([]);
  });

  it("accepts CRLF output from a Windows tsc", () => {
    expect(parseErrors(`${testError}\r\n  continuation\r\n`)).toEqual([
      { path: "test/js/y.test.ts", lines: [testError, "  continuation"] },
    ]);
  });

  it("captures a Windows drive-letter path whole", () => {
    const line =
      "C:\\Users\\x\\repo\\test\\js\\y.test.ts(1,1): error TS7005: Variable 'x' implicitly has an 'any' type.";
    expect(parseErrors(line)).toEqual([
      { path: "C:\\Users\\x\\repo\\test\\js\\y.test.ts", lines: [line] },
    ]);
  });
});

describe("filterProduction", () => {
  it("drops production blocks and reports how many", () => {
    const { gated, filtered } = filterProduction(
      parseErrors(`${productionError}\n${testError}`),
    );
    expect(filtered).toBe(1);
    expect(gated).toEqual([{ path: "test/js/y.test.ts", lines: [testError] }]);
    expect(PRODUCTION_PATH_RE.test(gated[0].path)).toBe(false);
  });

  it("keeps every non-production path, not just test/js", () => {
    const text = [
      "script/build/x.mjs(2,3): error TS7006: Parameter 'p' implicitly has an 'any' type.",
      "foliplus/js/y.ts(1,1): error TS7006: Parameter 'p' implicitly has an 'any' type.",
    ].join("\n");
    expect(filterProduction(parseErrors(text)).gated).toHaveLength(1);
    expect(filterProduction(parseErrors(text)).gated[0].path).toBe(
      "script/build/x.mjs",
    );
  });

  it("never drops a path-less block", () => {
    const { gated, filtered } = filterProduction(
      parseErrors("error TS5058: The specified path does not exist: 'x'."),
    );
    expect(filtered).toBe(0);
    expect(gated[0].path).toBe("");
  });

  it("only filters the repo-relative prefix, never an absolute one", () => {
    const absolute =
      "C:\\Users\\x\\repo\\foliplus\\js\\y.ts(1,1): error TS7006: Parameter 'p' implicitly has an 'any' type.";
    const { gated, filtered } = filterProduction(parseErrors(absolute));

    expect(filtered).toBe(0);
    expect(gated[0].path).toBe("C:\\Users\\x\\repo\\foliplus\\js\\y.ts");
  });

  it("returns empty counts for clean output", () => {
    expect(filterProduction(parseErrors(""))).toEqual({ gated: [], filtered: 0 });
  });
});

describe("runTsc", () => {
  it("defaults cwd to process.cwd()", () => {
    const spawn = vi.fn();
    runTsc({ spawn });

    const [bin, args, options] = spawn.mock.calls[0] ?? [];
    expect(bin).toBe(process.execPath);
    expect(args).toEqual([
      expect.stringMatching(/typescript[\\/]bin[\\/]tsc$/),
      "--noEmit",
      "--pretty",
      "false",
      "-p",
      "test/js/tsconfig.json",
    ]);
    expect(options.cwd).toBe(process.cwd());
    expect(options).toEqual({ cwd: process.cwd(), encoding: "utf8" });
  });

  it("honours an injected cwd", () => {
    const spawn = vi.fn();
    runTsc({ spawn, cwd: "/tmp/repo" });

    const [bin, args, options] = spawn.mock.calls[0] ?? [];
    expect(bin).toBe(process.execPath);
    expect(args[0]).toBe(resolve("/tmp/repo", "node_modules/typescript/bin/tsc"));
    expect(options.cwd).toBe("/tmp/repo");
  });
});

describe("main", () => {
  it("reports a clean run and exits 0", () => {
    const log = vi.fn();
    const error = vi.fn();
    const code = main({
      run: () => ({ status: 0, stdout: "", stderr: "" }),
      log,
      error,
    });

    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "test/js typecheck: 0 errors (production lines filtered by design: 0)",
    );
    expect(error).not.toHaveBeenCalled();
  });

  it("counts filtered production lines in the summary", () => {
    const log = vi.fn();
    const code = main({
      run: () => ({ status: 2, stdout: productionError, stderr: "" }),
      log,
      error: vi.fn(),
    });

    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "test/js typecheck: 0 errors (production lines filtered by design: 1)",
    );
  });

  it("prints gated blocks one error at a time and exits 1", () => {
    const log = vi.fn();
    const error = vi.fn();
    const code = main({
      run: () => ({ status: 2, stdout: "", stderr: testError }),
      log,
      error,
    });

    expect(code).toBe(1);
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(testError);
  });

  it("treats a spawn failure as a hard stop", () => {
    const error = vi.fn();
    const code = main({
      run: () => ({ status: 1, error: new Error("ENOENT") }),
      log: vi.fn(),
      error,
    });

    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith("Error: ENOENT");
  });

  it("treats an unexpected exit status as a hard stop", () => {
    const error = vi.fn();
    const code = main({
      run: () => ({ status: 7, stdout: "", stderr: "" }),
      log: vi.fn(),
      error,
    });

    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith("tsc exited 7");
  });

  it("tolerates a missing stdout and stderr", () => {
    const log = vi.fn();
    expect(main({ run: () => ({ status: 0 }), log, error: vi.fn() })).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "test/js typecheck: 0 errors (production lines filtered by design: 0)",
    );
  });
});

describe("resolveRoot", () => {
  /** Mock process.cwd() to return `dir`, run resolveRoot(argv). */
  const withMockCwd = (dir: string, argv: string[]) => {
    const spy = vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      return resolveRoot(argv);
    } finally {
      spy.mockRestore();
    }
  };

  it("returns --root value when --root is given", () => {
    expect(resolveRoot(["--root", "/tmp/myrepo"])).toBe(resolve("/tmp/myrepo"));
  });

  it("returns cwd when cwd has a package.json (npm run case)", () => {
    const dir = mkdtempSync(join(os.tmpdir(), "typecheck-root-"));
    writeFileSync(join(dir, "package.json"), "{}\n");
    try {
      expect(withMockCwd(dir, [])).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honours --root even when cwd is not a repo root", () => {
    // --root is checked before cwd, so a bare cwd is irrelevant.
    expect(resolveRoot(["--root", "/tmp/myrepo"])).toBe(resolve("/tmp/myrepo"));
  });

  it("resolves a relative --root against cwd", () => {
    const result = resolveRoot(["--root", "subdir"]);
    expect(result).toBe(resolve("subdir"));
  });

  it("throws when cwd is not a repo root and no --root is given", () => {
    const bare = mkdtempSync(join(os.tmpdir(), "typecheck-bare-"));
    try {
      expect(() => withMockCwd(bare, [])).toThrow(/not a repo root/);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("falls through to cwd when --root has no value (dangling flag)", () => {
    const dir = mkdtempSync(join(os.tmpdir(), "typecheck-root-"));
    writeFileSync(join(dir, "package.json"), "{}\n");
    try {
      // --root is present but has no value → override undefined → cwd arm.
      expect(withMockCwd(dir, ["--root"])).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("main with resolveRoot (cwd not a repo root)", () => {
  it("calls error and exits 1 when cwd is not a repo root", () => {
    const bare = mkdtempSync(join(os.tmpdir(), "typecheck-bare-"));
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(bare);
    try {
      const error = vi.fn();
      const code = main({ log: vi.fn(), error, argv: [] });
      expect(code).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("not a repo root"));
    } finally {
      cwdSpy.mockRestore();
      rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("main resolveRoot success path", () => {
  it("runs tsc and exits 0 when cwd is a valid repo root", () => {
    // The `out = runTsc({ cwd: root, spawn })` arm on the success path:
    // resolveRoot resolves, runTsc is invoked with that cwd, and the
    // stubbed spawn returns a clean tsc result so main exits 0.
    const repo = mkdtempSync(join(os.tmpdir(), "typecheck-ok-"));
    writeFileSync(join(repo, "package.json"), "{}\n");
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(repo);
    // The spawn injection point is typed `typeof spawnSync`, so the stub
    // returns the narrow shape runTsc reads (`status`) and casts the wider
    // SpawnSyncReturns fields the test does not exercise.
    const spawnResult = { status: 0, stdout: "", stderr: "" };
    const spawn = asDouble<typeof spawnSync>(vi.fn(() => spawnResult));
    try {
      const log = vi.fn();
      const code = main({ spawn, log, error: vi.fn(), argv: [] });
      expect(code).toBe(0);
      // The cast hides `.mock`; reach the call log through a narrow shape.
      const calls = asDouble<{ mock: { calls: unknown[][] } }>(spawn).mock.calls;
      expect(calls).toHaveLength(1);
      const call = calls[0] ?? [];
      const args = (call[1] as string[]) ?? [];
      const options = (call[2] as { cwd?: string }) ?? {};
      expect(options.cwd).toBe(repo);
      expect(args).toContain("-p");
      expect(log).toHaveBeenCalledWith(
        "test/js typecheck: 0 errors (production lines filtered by design: 0)",
      );
    } finally {
      cwdSpy.mockRestore();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
describe("isEntry", () => {
  it("fires when node runs the file directly", () => {
    const url = "file:///C:/repo/script/check/typecheck-test.mjs";
    expect(isEntry(url, fileURLToPath(url))).toBe(true);
  });

  it("stays quiet when a different file is running", () => {
    const url = "file:///C:/repo/script/check/typecheck-test.mjs";
    expect(isEntry(url, fileURLToPath("file:///C:/repo/vitest.mjs"))).toBe(false);
    expect(isEntry(url, undefined)).toBe(false);
  });
});
