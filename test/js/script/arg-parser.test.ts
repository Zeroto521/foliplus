import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { isEntry, parseArgs, runCli, usageText } from "#script/arg-parser.mjs";

const SPEC = {
  dev: { type: "bool", short: "d" },
  check: { type: "bool" },
  root: { type: "string", default: "." },
  names: { type: "array" },
  limit: { type: "number", default: 10 },
};

type Args = {
  help: boolean;
  errors: string[];
  dev: boolean;
  check: boolean;
  root: string;
  names: string[];
  limit: number;
};

const args = (argv: string[] = []): Args => parseArgs(argv, SPEC) as Args;

describe("parseArgs", () => {
  describe("boolean flags", () => {
    it("sets flag to true", () => {
      expect(args(["--dev"])).toMatchObject({ dev: true });
    });

    it("keeps flag false when not present", () => {
      expect(args([])).toMatchObject({ dev: false });
    });

    it("rejects value on boolean flag", () => {
      const r = args(["--dev=yes"]);
      expect(r.errors).toContain("--dev is a boolean flag, does not take a value");
    });
  });

  describe("string values", () => {
    it("parses --root=path", () => {
      const r = args(["--root=/foo"]);
      expect(r.root).toBe("/foo");
    });

    it("parses --root path", () => {
      const r = args(["--root", "/bar"]);
      expect(r.root).toBe("/bar");
    });

    it("reports missing value", () => {
      const r = args(["--root"]);
      expect(r.errors).toContain("--root requires a value");
    });

    it("uses default value when absent", () => {
      expect(args([]).root).toBe(".");
    });
  });

  describe("number values", () => {
    it("coerces --limit=25 to a number", () => {
      const r = args(["--limit=25"]);
      expect(r.limit).toBe(25);
      expect(typeof r.limit).toBe("number");
    });

    it("keeps a fractional value", () => {
      // Truncating would silently widen a threshold band, so `--limit 15.5`
      // must arrive as 15.5 rather than 15.
      expect(args(["--limit=15.5"]).limit).toBe(15.5);
    });

    it("parses a positional value", () => {
      expect(args(["--limit", "20"]).limit).toBe(20);
    });

    it("reports a non-numeric value and keeps the default", () => {
      // Silently keeping the default would run the tool at a threshold the
      // user never asked for, so this is an error instead.
      const r = args(["--limit=abc"]);
      expect(r.limit).toBe(10);
      expect(r.errors).toContain("--limit must be a number: abc");
    });

    it("treats a blank value as an omission", () => {
      // `Number("")` is 0, which would masquerade as an explicit zero rather
      // than a mistake.
      const r = args(["--limit="]);
      expect(r.limit).toBe(10);
      expect(r.errors).toContain("--limit requires a value");
    });

    it("uses the default when the flag is absent", () => {
      expect(args([]).limit).toBe(10);
    });
  });

  describe("array flags", () => {
    it("collects repeated values", () => {
      const r = args(["--names=alice", "--names=bob"]);
      expect(r.names).toEqual(["alice", "bob"]);
    });

    it("collects positional values", () => {
      const r = args(["--names", "alice", "--names", "bob"]);
      expect(r.names).toEqual(["alice", "bob"]);
    });

    it("starts empty", () => {
      expect(args([]).names).toEqual([]);
    });

    it("reports a repeated flag with no value at the end", () => {
      const r = args(["--names"]);
      expect(r.errors).toContain("--names requires a value");
    });
  });

  describe("short flags", () => {
    it("maps -d to --dev", () => {
      expect(args(["-d"]).dev).toBe(true);
    });

    it("reports unknown short flag", () => {
      const r = args(["-x"]);
      expect(r.errors).toContain("Unknown short flag: -x");
    });
  });

  describe("--help", () => {
    it("returns help=true for --help", () => {
      expect(args(["--help"]).help).toBe(true);
    });

    it("returns help=true for -h", () => {
      expect(args(["-h"]).help).toBe(true);
    });

    it("stops parsing after --help", () => {
      expect(args(["--help", "--dev"]).help).toBe(true);
    });
  });

  describe("unknown flags", () => {
    it("reports unknown flag", () => {
      const r = args(["--unknown"]);
      expect(r.errors).toContain("Unknown flag: --unknown");
    });

    it("reports unknown positional argument", () => {
      const r = args(["positional"]);
      expect(r.errors).toContain("Unknown argument: positional");
    });
  });

  describe("empty input", () => {
    it("returns all defaults with no errors", () => {
      const r = args([]);
      expect(r.errors).toEqual([]);
      expect(r.help).toBe(false);
      expect(r.dev).toBe(false);
      expect(r.check).toBe(false);
      expect(r.root).toBe(".");
      expect(r.limit).toBe(10);
      expect(r.names).toEqual([]);
    });
  });
});

describe("usageText", () => {
  it("renders usage header", () => {
    expect(usageText(SPEC)).toContain("Usage:");
  });

  it("includes all flags", () => {
    const output = usageText(SPEC);
    expect(output).toContain("--dev");
    expect(output).toContain("--check");
    expect(output).toContain("--root");
    expect(output).toContain("--names");
  });

  it("shows short flag alias", () => {
    expect(usageText(SPEC)).toContain("-d, --dev");
  });

  it("shows type hint for string", () => {
    expect(usageText(SPEC)).toContain("<path>");
  });

  it("shows type hint for number", () => {
    expect(usageText(SPEC)).toContain("--limit <n>");
  });

  it("shows [repeated] for array", () => {
    expect(usageText(SPEC)).toContain("[repeated]");
  });

  it("includes descriptions", () => {
    const spec2 = { verbose: { type: "bool", desc: "Verbose output" } };
    expect(usageText(spec2)).toContain("# Verbose output");
  });
});

// The one primitive every script uses to decide "am I the CLI entry?".
// Each case is a shape that was hand-rolled somewhere in script/ before this
// existed, so the matrix is the list of behaviors the migration must keep.
describe("isEntry", () => {
  const self = resolve("script/arg-parser.mjs");
  const selfUrl = pathToFileURL(self).href;

  it("is false when argv1 is undefined (node -e / REPL)", () => {
    expect(isEntry(selfUrl, undefined)).toBe(false);
  });

  it("is false for null and the empty string", () => {
    // The old `pathToFileURL(process.argv[1] ?? "")` shape resolved "" to the
    // cwd, which could only ever compare false by accident.
    expect(isEntry(selfUrl, null)).toBe(false);
    expect(isEntry(selfUrl, "")).toBe(false);
  });

  it("is true for the same file as an absolute path", () => {
    expect(isEntry(selfUrl, self)).toBe(true);
  });

  it("is true for the same file as a relative path", () => {
    const rel = relative(process.cwd(), self);
    expect(rel).not.toBe(self);
    expect(isEntry(selfUrl, rel)).toBe(true);
  });

  it("is false for a same-named file in another directory", () => {
    // The weakness of the basename/endsWith shapes: they accept a copy.
    const other = resolve("elsewhere", "arg-parser.mjs");
    expect(isEntry(selfUrl, other)).toBe(false);
  });

  it("survives spaces, #, ?, backslashes and Unicode in the path", () => {
    const tricky = join(process.cwd(), "a b", "c#d", "e?f", "sub\\dir", "ü.mjs");
    expect(isEntry(pathToFileURL(tricky).href, tricky)).toBe(true);
  });

  it("is why a hand-built file:// URL is not equivalent", () => {
    // V3 built `file://${path.replace(/\\/g, "/")}`: the URL parser reads
    // `#`/`?` as fragment/query and leaves spaces unescaped, so the comparison
    // silently fails exactly on the paths above.
    const tricky = join(process.cwd(), "a b", "c#d", "e?f", "ü.mjs");
    const naive = new URL(`file://${tricky.replace(/\\/g, "/")}`).href;
    expect(naive).not.toBe(pathToFileURL(tricky).href);
    expect(isEntry(naive, tricky)).toBe(false);
  });
});

describe("runCli", () => {
  const SELF = fileURLToPath(import.meta.url);

  /** Run `fn` and report the code it left on process.exitCode, restoring it
   *  afterwards: a CLI verdict is process-wide, so a leaked 1 would fail every
   *  later test in this worker. */
  const settle = async <T>(
    fn: () => T,
  ): Promise<{ code: number | string | null | undefined; result: Awaited<T> }> => {
    const prev = process.exitCode;
    try {
      const result = (await fn()) as Awaited<T>;
      return { code: process.exitCode, result };
    } finally {
      process.exitCode = prev;
    }
  };

  it("runs main with argv and lands its return on process.exitCode", async () => {
    const seen: string[][] = [];
    const { code, result } = await settle(() =>
      runCli(
        (argv: string[]) => {
          seen.push(argv);
          return 3;
        },
        import.meta.url,
        ["--x"],
        SELF,
      ),
    );
    expect(seen).toEqual([["--x"]]);
    expect(result).toBe(3);
    expect(code).toBe(3);
  });

  it("leaves main unrun and exitCode untouched when this module is not the entry", async () => {
    let ran = false;
    const { code, result } = await settle(() => {
      process.exitCode = 7;
      return runCli(
        () => {
          ran = true;
          return 1;
        },
        import.meta.url,
        [],
        "some/other/entry.mjs",
      );
    });
    expect(ran).toBe(false);
    expect(result).toBeUndefined();
    expect(code).toBe(7);
  });

  it("awaits an async main and lands its resolved code", async () => {
    const { code } = await settle(() =>
      runCli(async () => 5, import.meta.url, [], SELF),
    );
    expect(code).toBe(5);
  });

  it("counts a missing return value as success", async () => {
    const { code } = await settle(() =>
      runCli(() => undefined, import.meta.url, [], SELF),
    );
    expect(code).toBe(0);
  });

  it("reports a synchronous throw on stderr and exits 1", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { code } = await settle(() =>
      runCli(
        () => {
          throw new Error("boom");
        },
        import.meta.url,
        [],
        SELF,
      ),
    );
    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: "boom" }));
  });

  it("reports a rejected promise on stderr and exits 1", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { code } = await settle(() =>
      runCli(
        async () => {
          throw new Error("late");
        },
        import.meta.url,
        [],
        SELF,
      ),
    );
    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: "late" }));
  });
});
