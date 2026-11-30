import {
  PrettierOptions,
  buildConfigFixture,
  formatValue,
  main,
  resolveSchemaJson,
} from "./emit-config-fixture.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Shape matches the foliplus._config_schema dump. Two controls share the `filename`
// key with different defaults — the regression the per-control grouping fixes.
// `buildControlDefaults` only reads `field.default`, so the branch-covering
// table below uses a compact spec.
const field = (ts: string, value: unknown) => ({ ts, default: value });
const schema = {
  version: 1,
  shared: {
    name: {
      ts: "string",
      optional: false,
      nullable: false,
      runtime_only: false,
      dynamic: false,
    },
  },
  controls: {
    ExportControl: {
      filename: {
        ts: "string",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: "map",
      },
    },
    MeasureControl: {
      filename: {
        ts: "string",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: "measurements",
      },
    },
    SearchControl: {
      mode: {
        ts: "union",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        values: ["coord", "addr"],
        default: "coord",
      },
      provider_config: {
        ts: "object",
        optional: true,
        nullable: true,
        runtime_only: false,
        dynamic: false,
        default: null,
      },
    },
    // Exercises formatValue's remaining value shapes: number, boolean, empty
    // array, non-empty array, and a nested object. Names are synthetic — the
    // real schema dump never declares an empty array or object default.
    DemoControl: {
      num_classes: field("number", 6),
      label_show: field("bool", true),
      groups: field("array_string", []),
      schemes: field("array_string", ["Blues", "Reds"]),
      label_format: field("object", { digits: 2 }),
      // No `default` key: buildControlDefaults must drop it rather than emit an
      // `undefined` literal into the fixture.
      tooltip_style: {
        ts: "string",
        optional: true,
        nullable: false,
      },
    },
  },
};

// buildConfigFixture hands its output to prettier with the repo config, so a
// single call can take several seconds. Under the full suite's parallel load
// the first one in a file exceeded the default 5 s budget and failed at the
// `it(` line, which said nothing about the fixture — the same situation
// bundle-size-check.test.ts handles with SLOW. Assertions are unchanged.
const SLOW = 30000;

describe("PrettierOptions", () => {
  it("resolves the repo config so format() agrees with format:check", () => {
    // Same failure mode as the schema generator: a directory argument made
    // resolveConfig() search the parent directory and left format() on bare
    // prettier defaults in CI.
    const config = PrettierOptions as unknown as Record<string, unknown>;
    expect(Object.keys(config).length).toBeGreaterThan(0);
    expect(Array.isArray(config.plugins)).toBe(true);
    expect((config.plugins as unknown[]).length).toBeGreaterThan(0);
    expect(Array.isArray(config.importOrder)).toBe(true);
  });

  it("falls back to {} when resolveConfig returns null", async () => {
    vi.doMock("prettier", () => ({
      resolveConfig: vi.fn().mockResolvedValue(null),
      format: vi.fn().mockResolvedValue("formatted"),
    }));
    vi.resetModules();
    try {
      const mod = await import("./emit-config-fixture.mjs");
      expect(mod.PrettierOptions).toEqual({});
    } finally {
      vi.doUnmock("prettier");
      vi.resetModules();
    }
  });
});

describe("buildConfigFixture", () => {
  it(
    "groups defaults per control — no cross-control collision",
    async () => {
      const text = await buildConfigFixture(schema);
      // Both filename defaults survive; the earlier one no longer overwrites.
      expect(text).toMatch(/ExportControl: \{\n    filename: "map"/);
      expect(text).toMatch(/MeasureControl: \{\n    filename: "measurements"/);
    },
    SLOW,
  );

  it(
    "serializes explicit null defaults as null",
    async () => {
      const text = await buildConfigFixture(schema);
      expect(text).toMatch(/provider_config: null,/);
    },
    SLOW,
  );

  it(
    "makeConfig takes controlName and merges overrides last",
    async () => {
      const text = await buildConfigFixture(schema);
      expect(text).toContain("function makeConfig(");
      expect(text).toContain("controlName: string,");
      expect(text).toContain("overrides?: Partial<ComponentConfig>,");
      expect(text).toMatch(/name: controlName,/);
      expect(text).toContain("...CONFIG_DEFAULTS[controlName],");
      expect(text).toContain("...overrides,");
    },
    SLOW,
  );

  it(
    "exports makeConfig via a bottom aggregate block",
    async () => {
      const text = await buildConfigFixture(schema);
      const tail = text.slice(text.indexOf("export {"));
      expect(tail).toContain("export { makeConfig };");
      // No inline export on the function declaration itself.
      expect(text).not.toContain("export function makeConfig");
    },
    SLOW,
  );

  it(
    "is deterministic across calls",
    async () => {
      const a = await buildConfigFixture(schema);
      const b = await buildConfigFixture(schema);
      expect(a).toBe(b);
    },
    SLOW,
  );

  it(
    "renders every JSON value shape formatValue can receive",
    async () => {
      const text = await buildConfigFixture(schema);
      expect(text).toMatch(/num_classes: 6,/);
      expect(text).toMatch(/label_show: true,/);
      expect(text).toMatch(/groups: \[\],/);
      expect(text).toMatch(/schemes: \["Blues", "Reds"\],/);
      expect(text).toMatch(/label_format: \{ digits: 2 \},/);
    },
    SLOW,
  );

  it(
    "omits fields that declare no default",
    async () => {
      const text = await buildConfigFixture(schema);
      expect(text).not.toContain("tooltip_style");
    },
    SLOW,
  );
});

describe("formatValue", () => {
  it("throws on a value that cannot come from the schema JSON", () => {
    // buildControlDefaults only ever hands it JSON values, so anything else is
    // a caller bug. Failing loudly beats emitting a silent `undefined` or `{}`
    // literal into the generated fixture.
    expect(() => formatValue(Symbol("x"))).toThrow("unsupported value of type symbol");
    expect(() => formatValue(() => 1)).toThrow("unsupported value of type function");
  });
});

describe("main", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it(
    "reads --json and writes the generated fixture to --out",
    async () => {
      dir = mkdtempSync(join(tmpdir(), "config-fixture-"));
      const jsonPath = join(dir, "config-schema.json");
      const outPath = join(dir, "config-fixture.ts");
      writeFileSync(jsonPath, JSON.stringify(schema), "utf-8");

      await main({ json: jsonPath, out: outPath } as any);

      const text = readFileSync(outPath, "utf-8");
      expect(text).toContain(
        "AUTO-GENERATED by test/js/script/emit-config-fixture.mjs",
      );
      expect(text).toContain("export { makeConfig };");
      expect(text).toMatch(/filename: "map"/);
      expect(text).toMatch(/filename: "measurements"/);
    },
    SLOW,
  );
});

describe("main --verify", () => {
  let dir: string | undefined;
  let jsonPath: string;
  let outPath: string;
  let expected: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "config-fixture-verify-"));
    jsonPath = join(dir, "config-schema.json");
    outPath = join(dir, "config-fixture.ts");
    writeFileSync(jsonPath, JSON.stringify(schema), "utf-8");
    expected = await buildConfigFixture(schema);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const verify = async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null) => {
        throw new Error(`exit:${code}`);
      });
    try {
      await main({ json: jsonPath, out: outPath, verify: true } as any);
      return { exit: exit.mock.calls, error: error.mock.calls.join("\n") };
    } catch (err) {
      return {
        exit: exit.mock.calls,
        error: error.mock.calls.join("\n"),
        thrown: String(err),
      };
    }
  };

  it(
    "accepts byte-identical output and CRLF-only drift",
    async () => {
      writeFileSync(outPath, expected, "utf-8");
      expect((await verify()).exit).toEqual([]);
      writeFileSync(outPath, expected.replace(/\n/g, "\r\n"), "utf-8");
      expect((await verify()).exit).toEqual([]);
    },
    SLOW,
  );

  it(
    "rejects a stale hand edit and prints the regeneration commands",
    async () => {
      writeFileSync(
        outPath,
        expected.replace('filename: "map"', 'filename: "stale"'),
        "utf-8",
      );
      const result = await verify();
      expect(result.exit[0]?.[0]).toBe(1);
      expect(result.error).toMatch(/out of date|stale/);
      expect(result.error).toContain("python -m foliplus._config_schema --out");
      expect(result.error).toContain("emit-config-fixture.mjs");
    },
    SLOW,
  );

  it(
    "rejects a missing file, a BOM and formatting drift",
    async () => {
      const missing = await verify();
      expect(missing.exit[0]?.[0]).toBe(1);
      expect(missing.error).toMatch(/missing|not found|out of date/i);

      writeFileSync(outPath, `\uFEFF${expected}`, "utf-8");
      expect((await verify()).exit[0]?.[0]).toBe(1);

      writeFileSync(outPath, `${expected}\n`, "utf-8");
      expect((await verify()).exit[0]?.[0]).toBe(1);
    },
    SLOW,
  );
});

describe("resolveSchemaJson", () => {
  it("resolves --json", () => {
    expect(resolveSchemaJson({ json: "x.json" })).toBe(resolve("x.json"));
  });

  it("fails loudly when --json is omitted — no self-dump fallback", () => {
    // The script no longer spawns Python as a fallback for a missing --json:
    // that path is exactly the one that kept the JS job on branca. The error
    // points at the manual two-command regeneration sequence so a caller does
    // not have to read the header comment to figure it out.
    expect(() => resolveSchemaJson({})).toThrow(/--json is required/);
    expect(() => resolveSchemaJson({})).toThrow(
      /python -m foliplus\._config_schema --out/,
    );
  });
});

describe("CLI entry", () => {
  // `parseArgs(process.argv.slice(2))` and the self-detection guard both run at
  // import time, so they are only reachable by re-importing the module with
  // argv replaced. vi.resetModules() re-runs the module body; trapping
  // process.exit turns the exit into a rejection instead of killing the worker.
  const SCRIPT = resolve(
    process.cwd(),
    "test",
    "js",
    "script",
    "emit-config-fixture.mjs",
  );

  const trapExit = () =>
    vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });

  const runCli = async (argv: string[]) => {
    const original = process.argv;
    try {
      Object.defineProperty(process, "argv", {
        value: argv,
        writable: true,
        configurable: true,
      });
      vi.resetModules();
      return await import("./emit-config-fixture.mjs");
    } finally {
      Object.defineProperty(process, "argv", {
        value: original,
        writable: true,
        configurable: true,
      });
    }
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it(
    "runs main() only when launched directly as a script",
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), "config-fixture-cli-"));
      const jsonPath = join(tmp, "config-schema.json");
      const outPath = join(tmp, "config-fixture.ts");
      writeFileSync(jsonPath, JSON.stringify(schema), "utf-8");
      try {
        await runCli(["node", SCRIPT, "--json", jsonPath, "--out", outPath]);
        const text = readFileSync(outPath, "utf-8");
        expect(text).toContain(
          "AUTO-GENERATED by test/js/script/emit-config-fixture.mjs",
        );
        expect(text).toContain("export { makeConfig };");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    SLOW,
  );
});
