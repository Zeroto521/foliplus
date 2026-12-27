// test/js/script/check/underscore-prefix-scan.test.ts — canonical scanner coverage.
// Temp trees exercise both outcomes, all walk legs and the CLI entry.
import { runCli as runScript } from "../../fixture.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, scan } from "#script/check/underscore-prefix-scan.mjs";

const scanner = resolve(process.cwd(), "script/check/underscore-prefix-scan.mjs");
const roots: string[] = [];

const makeRoot = (withHit: boolean): string => {
  const root = mkdtempSync(join(tmpdir(), "underscore-scan-"));
  roots.push(root);
  const js = join(root, "foliplus", "js");
  mkdirSync(join(js, "sub"), { recursive: true });
  writeFileSync(join(js, "a.ts"), withHit ? "const _index = -1;" : "const ok = 1;");
  writeFileSync(join(js, "b.tsx"), "const _cleanup = null;");
  writeFileSync(join(js, "sub", "c.ts"), "const plain = 2;");
  return root;
};

describe("underscore-prefix scan", () => {
  const makeMaskRoot = (sources: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), "underscore-mask-"));
    roots.push(root);
    const js = join(root, "foliplus", "js");
    mkdirSync(js, { recursive: true });
    for (const [name, content] of Object.entries(sources)) {
      writeFileSync(join(js, name), content);
    }
    return root;
  };

  it("ignores old spellings that appear only in comments, strings or regexes", () => {
    const root = makeMaskRoot({
      "comments.ts": "// const _index = -1;\n/* _cleanup */\n",
      "strings.ts":
        'const a = "_index";\nconst b = `_cleanup`;\nconst re = /_TABLES/;\n',
    });
    expect(scan(root)).toEqual([]);
  });

  it("still reports a real code identifier after masking", () => {
    const root = makeMaskRoot({ "bad.ts": "const _index = -1;\n" });
    expect(scan(root)).toEqual(["foliplus/js/bad.ts :: _index"]);
  });

  it("finds no old spellings in the production tree", () => {
    expect(scan()).toEqual([]);
  });

  it("reports a hit only from .ts files, including nested folders", () => {
    expect(scan(makeRoot(true))).toEqual(["foliplus/js/a.ts :: _index"]);
    expect(scan(makeRoot(false))).toEqual([]);
  });

  it("main logs and returns the hit verdict", () => {
    expect(main(makeRoot(true))).toBe(1);
    expect(main(makeRoot(false))).toBe(0);
  });

  it("CLI exits 1 and prints the hit count for a violating root", () => {
    const root = makeRoot(true);
    // The root is an argument, not the cwd: the default is this repo.
    const run = spawnSync(process.execPath, [scanner, root], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("foliplus/js/a.ts :: _index");
    expect(run.stderr).toContain("underscore-prefix-scan: 1 violation(s)");
  });

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
});

describe("CLI entry", () => {
  it("sets the exit code from main when argv[1] is this module", async () => {
    const prev = process.exitCode;
    process.exitCode = 0;
    try {
      await runScript("#script/check/underscore-prefix-scan.mjs", ["node", scanner]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = prev;
    }
  });
});
