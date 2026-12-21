// test/js/script/check/persistence-bench — the bench runner's argument gate.
import { runCli, trapExit } from "../../fixture.js";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const SCRIPT = resolve("script/check/persistence-bench.mjs");

/** Run the CLI entry with the given arguments and the real script path, so the
 *  direct-launch guard sees a match. */
const run = (argv: string[]) =>
  runCli("#script/check/persistence-bench.mjs", ["node", SCRIPT, ...argv]);

describe("persistence-bench CLI", () => {
  afterEach(() => {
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
  });

  it("refuses --release with fewer than eight processes", async () => {
    const exit = trapExit();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(run(["--release", "--processes", "4"])).rejects.toThrow("exit:2");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("--release needs at least 8 processes"),
    );
    expect(exit).toHaveBeenCalledWith(2);
  });
});
