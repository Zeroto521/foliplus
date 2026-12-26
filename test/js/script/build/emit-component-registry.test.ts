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
  runMain,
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
  it("--help prints the usage and returns 0", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await runMain(["--help"])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints the error and returns 1 on an unknown flag", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runMain(["--bogus"])).toBe(1);
    expect(error.mock.calls.join("\n")).toContain("Unknown flag: --bogus");
  });

  it("renders the registry from argv through the same option pipeline", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    expect(await runMain(["--json", json, "--out", out])).toBe(0);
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
    expect(await main({ json, out, verify: true })).toBe(0);

    writeFileSync(out, "stale\n", "utf-8");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main({ json, out, verify: true })).toBe(1);
    expect(error.mock.calls.join("\n")).toContain("out of date");
  });

  it("names a missing --json dump instead of an ENOENT stack", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = join(tmp, "absent.json");
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main({ json, out, verify: false })).toBe(1);
    const printed = error.mock.calls.join("\n");
    expect(printed).toContain(`cannot read ${json}`);
    expect(printed).not.toContain("ENOENT");
  });

  it("names a malformed --json dump instead of a SyntaxError", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("bad.json", "{not json");
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main({ json, out, verify: false })).toBe(1);
    const printed = error.mock.calls.join("\n");
    expect(printed).toContain(`${json} is not valid JSON`);
    expect(printed).not.toContain("SyntaxError");
  });

  it("names a missing --verify target instead of an ENOENT stack", async () => {
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp, "absent.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main({ json, out, verify: true })).toBe(1);
    expect(error.mock.calls.join("\n")).toContain(`cannot read ${out}`);
  });

  it("names a dump without a usable roster instead of a stack", async () => {
    // Valid JSON, wrong shape: the generator's Error is a bad input too, so it
    // must print one line naming the dump and the reason.
    tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
    const json = tempFile("no-controls.json", JSON.stringify({ version: 1 }));
    const out = join(tmp, "componentRegistry.ts");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main({ json, out, verify: false })).toBe(1);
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
    try {
      const mod = await import("#script/build/emit-component-registry.mjs");
      expect(await mod.main({ out } as never)).toBe(1);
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
