// test/js/script/build/emit-component-registry.test.ts
// The generated control roster: one entry per Python control, key === value,
// and a stale committed file fails the verify mode instead of passing silently.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildComponentRegistry,
  componentNames,
  main,
} from "#script/build/emit-component-registry.mjs";

const dump = (controls: string[]) => ({
  version: 1,
  common: {},
  controls: Object.fromEntries(controls.map(name => [name, {}])),
});

let tmp: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  if (tmp) {
    rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  }
});

const tempFile = (name: string, text: string): string => {
  tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
  const path = join(tmp, name);
  writeFileSync(path, text, "utf-8");
  return path;
};

// Trapping process.exit turns the CLI's exit into a rejection instead of
// killing the worker, so every contract branch is assertable in-process.
const trapExit = () =>
  vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null) => {
    throw new Error(`exit:${code}`);
  }) as never);

describe("componentNames", () => {
  it("returns the control keys sorted", () => {
    expect(componentNames(dump(["SearchControl", "ExportControl"]))).toEqual([
      "ExportControl",
      "SearchControl",
    ]);
  });

  it("rejects a dump without a controls object", () => {
    expect(() => componentNames({})).toThrow(/no `controls`/);
  });

  it("rejects an empty roster instead of emitting a vacuous table", () => {
    expect(() => componentNames(dump([]))).toThrow(/empty/);
  });
});

describe("CLI entry", () => {
  // The top-level parseArgs and the self-detection guard run at import time,
  // so they are only reachable by re-importing with argv replaced. Trapping
  // process.exit turns the exit into a rejection instead of killing the worker.
  const SCRIPT = resolve(
    process.cwd(),
    "script",
    "build",
    "emit-component-registry.mjs",
  );

  const runCli = async (argv: string[]) => {
    const original = process.argv;
    try {
      Object.defineProperty(process, "argv", {
        value: argv,
        writable: true,
        configurable: true,
      });
      vi.resetModules();
      return await import("#script/build/emit-component-registry.mjs");
    } finally {
      Object.defineProperty(process, "argv", {
        value: original,
        writable: true,
        configurable: true,
      });
    }
  };

  it("--help prints the usage and exits 0", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = trapExit();
    await expect(runCli(["node", SCRIPT, "--help"])).rejects.toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints the error and exits 1 on an unknown flag", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    await expect(runCli(["node", SCRIPT, "--bogus"])).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("Unknown flag: --bogus");
  });

  it("writes the registry when launched directly as a script", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    await runCli(["node", SCRIPT, "--json", json, "--out", out]);
    expect(readFileSync(out, "utf-8")).toContain('MeasureControl: "MeasureControl",');
  });
});

describe("buildComponentRegistry", () => {
  it("emits every name as both key and value, sorted", async () => {
    const text = await buildComponentRegistry(dump(["ScaleControl", "MeasureControl"]));
    expect(text).toContain('MeasureControl: "MeasureControl",');
    expect(text).toContain('ScaleControl: "ScaleControl",');
    expect(text.indexOf("MeasureControl")).toBeLessThan(text.indexOf("ScaleControl"));
  });

  it("exports the table in one bottom export block", async () => {
    const text = await buildComponentRegistry(dump(["MeasureControl"]));
    expect(text).toContain("export { COMPONENTS };");
    expect(text).not.toContain("export const");
  });
});

describe("main", () => {
  it("writes the registry in write mode", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    await main({ json, out, verify: false });
    expect(readFileSync(out, "utf-8")).toContain('MeasureControl: "MeasureControl",');
  });

  it("accepts a fresh file and rejects a stale one in verify mode", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    await main({ json, out, verify: false });
    await expect(main({ json, out, verify: true })).resolves.toBeUndefined();

    writeFileSync(out, "stale\n", "utf-8");
    const exit = vi.spyOn(process, "exit").mockImplementation(((
      code?: string | number | null,
    ) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(main({ json, out, verify: true })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("out of date");
  });

  it("names a missing --json dump instead of an ENOENT stack", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = join(tmp, "absent.json");
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    await expect(main({ json, out, verify: false })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    const printed = error.mock.calls.join("\n");
    expect(printed).toContain(`cannot read ${json}`);
    expect(printed).not.toContain("ENOENT");
  });

  it("names a malformed --json dump instead of a SyntaxError", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("bad.json", "{not json");
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    await expect(main({ json, out, verify: false })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    const printed = error.mock.calls.join("\n");
    expect(printed).toContain(`${json} is not valid JSON`);
    expect(printed).not.toContain("SyntaxError");
  });

  it("names a missing --verify target instead of an ENOENT stack", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp, "absent.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    await expect(main({ json, out, verify: true })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain(`cannot read ${out}`);
  });

  it("names a dump without a usable roster instead of a stack", async () => {
    // Valid JSON, wrong shape: the generator's Error is a bad input too, so it
    // must print one line naming the dump and the reason.
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("no-controls.json", JSON.stringify({ version: 1 }));
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    await expect(main({ json, out, verify: false })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    const printed = error.mock.calls.join("\n");
    expect(printed).toContain(`${json}: schema dump has no \`controls\` object`);
    expect(printed).not.toContain("    at ");
  });

  it("reads a dump from stdin when --json is omitted", async () => {
    // The usage advertises "default: stdin", so the stdin path is a real input
    // path and must render the roster exactly like the file path.
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const out = join(tmp, "componentRegistry.ts");
    const readFileSyncMock = vi.fn((p: number | string) =>
      p === 0 ? JSON.stringify(dump(["MeasureControl"])) : "",
    );
    const writeFileSyncMock = vi.fn();
    vi.doMock("fs", () => ({
      default: {
        existsSync,
        readFileSync: readFileSyncMock,
        writeFileSync: writeFileSyncMock,
      },
      existsSync,
      readFileSync: readFileSyncMock,
      writeFileSync: writeFileSyncMock,
    }));
    vi.doMock("prettier", () => ({
      resolveConfig: vi.fn().mockResolvedValue(null),
      format: vi.fn().mockResolvedValue("formatted"),
    }));
    vi.resetModules();
    try {
      const mod = await import("#script/build/emit-component-registry.mjs");
      await mod.main({ out } as never);
      expect(readFileSyncMock).toHaveBeenCalledWith(0, "utf8");
      expect(writeFileSyncMock).toHaveBeenCalledWith(out, "formatted", "utf-8");
    } finally {
      vi.doUnmock("fs");
      vi.doUnmock("prettier");
      vi.resetModules();
    }
  });

  it("reports a malformed stdin dump instead of a SyntaxError", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const out = join(tmp, "componentRegistry.ts");
    const readFileSyncMock = vi.fn((p: number | string) =>
      p === 0 ? "{not json" : "",
    );
    vi.doMock("fs", () => ({
      default: { existsSync, readFileSync: readFileSyncMock, writeFileSync: vi.fn() },
      existsSync,
      readFileSync: readFileSyncMock,
      writeFileSync: vi.fn(),
    }));
    vi.doMock("prettier", () => ({
      resolveConfig: vi.fn().mockResolvedValue(null),
      format: vi.fn().mockResolvedValue("formatted"),
    }));
    vi.resetModules();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    try {
      const mod = await import("#script/build/emit-component-registry.mjs");
      await expect(mod.main({ out } as never)).rejects.toThrow("exit:1");
      expect(exit).toHaveBeenCalledWith(1);
      const printed = error.mock.calls.join("\n");
      expect(printed).toContain("stdin is not valid JSON");
      expect(printed).not.toContain("SyntaxError");
    } finally {
      vi.doUnmock("fs");
      vi.doUnmock("prettier");
      vi.resetModules();
    }
  });
});
