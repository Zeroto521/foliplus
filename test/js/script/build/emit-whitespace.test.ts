// test/js/script/build/emit-whitespace — the whitespace table generator.
//
// The generated table is only as good as the renderer: a wrong wrap, a dropped
// header or a parser that accepts a malformed table would let a stale or
// hand-edited module pass the byte-equality guard. The CLI entry point is
// driven through an injected environment so its branches are exercised
// in-process; the last case spawns the real CLI to cover the direct-execution
// line a unit test cannot reach.
import { runCli as runScript } from "#test/fixture.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  main,
  parseCodepoints,
  renderWhitespaceTable,
} from "#script/build/emit-whitespace.mjs";

const ROOT = "review-root";
const SOURCE = "foliplus/_whitespace.json";
const TARGET = "foliplus/js/platform/whitespaceTable.ts";

/** An in-memory CLI environment: files by repo-relative path, captured output. */
const memoryEnv = (files: Record<string, string>) => {
  const written: Record<string, string> = {};
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    written,
    logs,
    errors,
    overrides: {
      root: ROOT,
      read: (path: string): string => {
        const rel = relative(ROOT, path).replace(/\\/g, "/");
        if (!(rel in files)) throw new Error(`ENOENT ${rel}`);
        return files[rel];
      },
      write: (path: string, data: string): void => {
        written[relative(ROOT, path).replace(/\\/g, "/")] = data;
      },
      log: (message: string): void => {
        logs.push(message);
      },
      error: (message: string): void => {
        errors.push(message);
      },
    },
  };
};

describe("parseCodepoints", () => {
  it("accepts one canonical table", () => {
    expect(parseCodepoints("[9, 10, 32]")).toEqual([9, 10, 32]);
  });

  it("refuses a malformed table instead of comparing an empty set", () => {
    expect(() => parseCodepoints("{}")).toThrow(/JSON array/);
    expect(() => parseCodepoints("[]")).toThrow(/empty/);
    expect(() => parseCodepoints("[32, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[9, 9]")).toThrow(/sorted/);
    expect(() => parseCodepoints("[true]")).toThrow(/code point/);
    expect(() => parseCodepoints("[1114112]")).toThrow(/code point/);
    expect(() => parseCodepoints('["9"]')).toThrow(/code point/);
  });
});

describe("renderWhitespaceTable", () => {
  it("renders the generated header, the array and one export", () => {
    const text = renderWhitespaceTable([9, 10, 32]);
    expect(text).toContain("GENERATED from foliplus/_whitespace.json; do not edit.");
    expect(text).toContain("const SHARED_WHITESPACE_CODEPOINTS: readonly number[] = [");
    expect(text).toContain("  0x9, 0xa, 0x20,");
    expect(text).toContain("export { SHARED_WHITESPACE_CODEPOINTS };");
  });

  it("wraps the array at the print width", () => {
    const text = renderWhitespaceTable(
      Array.from({ length: 40 }, (_, index) => index + 9),
    );
    const rows = text.split("\n").filter(line => line.trimStart().startsWith("0x"));
    expect(rows.length).toBeGreaterThan(1);
    expect(Math.max(...rows.map(row => row.length))).toBeLessThanOrEqual(88);
  });

  it("is deterministic", () => {
    expect(renderWhitespaceTable([9, 32, 0xfeff])).toBe(
      renderWhitespaceTable([9, 32, 0xfeff]),
    );
  });
});

describe("main", () => {
  it("--help prints the usage and succeeds", () => {
    const logs: string[] = [];
    expect(main({ argv: ["--help"], log: (m: string) => logs.push(m) })).toBe(0);
    expect(logs.join("\n")).toContain("--check");
  });

  it("an unknown argument reports the error and fails", () => {
    const errors: string[] = [];
    expect(main({ argv: ["--bogus"], error: (m: string) => errors.push(m) })).toBe(1);
    expect(errors.join("\n")).not.toBe("");
  });

  it("--check passes when the committed table is current", () => {
    const source = "[9, 32]";
    const { overrides, logs } = memoryEnv({
      [SOURCE]: source,
      [TARGET]: renderWhitespaceTable(parseCodepoints(source)),
    });
    expect(main({ ...overrides, argv: ["--check"] })).toBe(0);
    expect(logs.join("\n")).toContain("is up to date");
  });

  it("--check fails when the committed table is stale", () => {
    const { overrides, errors } = memoryEnv({
      [SOURCE]: "[9, 32]",
      [TARGET]: renderWhitespaceTable([32]),
    });
    expect(main({ ...overrides, argv: ["--check"] })).toBe(1);
    expect(errors.join("\n")).toContain("is stale");
  });

  it("writes the rendered table without --check", () => {
    const { overrides, written, logs } = memoryEnv({ [SOURCE]: "[9, 32]" });
    expect(main(overrides)).toBe(0);
    expect(written[TARGET]).toBe(renderWhitespaceTable([9, 32]));
    expect(logs.join("\n")).toContain("wrote");
  });

  it("defaults to the process wiring when nothing is injected", () => {
    // Exercises the default read/write/log/error arrows: a temp root with real
    // files drives the write path, the check path and the stale-error path.
    const root = mkdtempSync(join(tmpdir(), "emit-whitespace-"));
    try {
      mkdirSync(join(root, "foliplus", "js", "platform"), { recursive: true });
      writeFileSync(join(root, SOURCE), "[9, 32]");
      expect(main({ root })).toBe(0);
      expect(main({ root, argv: ["--check"] })).toBe(0);
      writeFileSync(join(root, TARGET), "stale");
      expect(main({ root, argv: ["--check"] })).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("normalizes CRLF source and target line endings before comparing", () => {
    // The source and the committed table both arrive with CRLF on Windows
    // checkouts; the parse and the stale comparison must agree with the LF
    // render, or a fresh checkout would fail --check on line endings alone.
    const { overrides, written } = memoryEnv({ [SOURCE]: "[9, 32]\r\n" });
    expect(main(overrides)).toBe(0);
    expect(written[TARGET]).toBe(renderWhitespaceTable([9, 32]));
    const crlf = memoryEnv({
      [SOURCE]: "[9, 32]\r\n",
      [TARGET]: renderWhitespaceTable([9, 32]).replace(/\n/g, "\r\n"),
    });
    expect(main({ ...crlf.overrides, argv: ["--check"] })).toBe(0);
  });

  it("reports a missing source instead of throwing", () => {
    const { overrides, errors } = memoryEnv({});
    expect(main(overrides)).toBe(1);
    expect(errors.join("\n")).toContain(`${SOURCE} is missing or unreadable`);
  });

  it("reports a malformed source instead of throwing", () => {
    const { overrides, errors } = memoryEnv({ [SOURCE]: "{not json" });
    expect(main(overrides)).toBe(1);
    expect(errors.join("\n")).toContain(`${SOURCE} is not a valid whitespace table`);
  });

  it("reports an invalid table entry instead of throwing", () => {
    // Validation rejections (not just JSON.parse) are bad inputs too: each
    // must reach the caller's one-line message, never a stack.
    const { overrides, errors } = memoryEnv({ [SOURCE]: "[9, true]" });
    expect(main(overrides)).toBe(1);
    const printed = errors.join("\n");
    expect(printed).toContain(`${SOURCE} is not a valid whitespace table`);
    expect(printed).toContain("is not a code point");
  });

  it("reports a missing --check target instead of throwing", () => {
    const { overrides, errors } = memoryEnv({ [SOURCE]: "[9, 32]" });
    expect(main({ ...overrides, argv: ["--check"] })).toBe(1);
    expect(errors.join("\n")).toContain(`${TARGET} is missing or unreadable`);
  });

  it("runs end to end as the real CLI", () => {
    const out = execFileSync(
      process.execPath,
      ["script/build/emit-whitespace.mjs", "--check"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(out).toContain("is up to date");
  });
});

describe("CLI entry", () => {
  it("runs main in-process when argv[1] is this module", async () => {
    const prev = process.exitCode;
    process.exitCode = 0;
    try {
      await runScript("#script/build/emit-whitespace.mjs", [
        "node",
        resolve("script/build/emit-whitespace.mjs"),
        "--help",
      ]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = prev;
    }
  });
});
