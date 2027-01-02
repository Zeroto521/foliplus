// Guard test for `script/check/cli-entry.mjs` — the guard that keeps CLI entry
// detection single-sourced through `isEntry()`. It pins the real tree (zero
// hand-rolled entries), proves the scanner is a real scan (file floor), and
// drives every rejected shape (V1/V3/V4/V5/V6/V7) plus the masked-comment and
// allowlist probes, so the guard cannot go decorative.
import { runCli as runScript } from "#test/fixture.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTRY_ALLOWLIST,
  RUN_CLI_USERS_FLOOR,
  SCANNED_FILES_FLOOR,
  checkSource,
  main,
  scanCliEntry,
  scanExitConvergence,
} from "#script/check/cli-entry.mjs";
import { maskNonCode as maskCode } from "#script/check/lexical-mask.mjs";

const REPO_ROOT = process.cwd();
const SELF = resolve("script/check/cli-entry.mjs");

/** Run `fn` against a throwaway tree built from `files` (repo-relative path). */
const withTree = (files: Record<string, string>, fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), "cli-entry-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// The seven hand-rolled shapes the migration removed, as source fixtures.
const V1 =
  "if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {\n  main();\n}\n";
const V2 =
  'if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {\n  main();\n}\n';
const V3 =
  'if (\n  process.argv[1] &&\n  import.meta.url === new URL(`file://${process.argv[1].replace(/\\\\/g, "/")}`).href\n) {\n  process.exit(main());\n}\n';
const V4 =
  "if (process.argv[1] && path.basename(import.meta.url) === path.basename(process.argv[1])) {\n  main();\n}\n";
const V5 =
  'if (process.argv[1] && process.argv[1].endsWith("scan.mjs")) {\n  main();\n}\n';
const V6 =
  "const runCli = (argv, entry, selfUrl = fileURLToPath(import.meta.url)) => {\n  if (entry !== undefined && path.resolve(entry) === selfUrl) {\n    process.exitCode = main(argv[0]);\n  }\n};\nrunCli(process.argv.slice(2), process.argv[1]);\n";
const V7 =
  "const isMain = (importMetaUrl, argv1) => argv1 === fileURLToPath(importMetaUrl);\nprocess.exitCode = isMain(import.meta.url, process.argv[1]) ? main() : process.exitCode;\n";

const ALLOWED = "if (isEntry(import.meta.url, process.argv[1])) {\n  main();\n}\n";
const ALLOWED_SWAPPED = "isEntry(process.argv[1], import.meta.url);\n";
const ALLOWED_RUN_CLI =
  "const runCli = (argv, entry, selfUrl = fileURLToPath(import.meta.url)) => {\n  if (isEntry(pathToFileURL(selfUrl).href, entry)) {\n    process.exitCode = main(argv[0]);\n  }\n};\nrunCli(process.argv.slice(2), process.argv[1]);\n";

describe("cli-entry guard: the real tree", () => {
  it("finds no hand-rolled entry detection", () => {
    const { violations, stale } = scanCliEntry(REPO_ROOT);
    expect(violations).toEqual([]);
    expect(stale).toEqual([]);
  });

  it("is a real scan: the walk sees every script module", () => {
    // A broken walk would make the assertion above vacuously green.
    const { scanned } = scanCliEntry(REPO_ROOT);
    expect(scanned.length).toBeGreaterThanOrEqual(SCANNED_FILES_FLOOR);
    expect(scanned).toContain("script/arg-parser.mjs");
    expect(scanned).toContain("script/check/cli-entry.mjs");
  });

  it("keeps the allowlist empty", () => {
    expect(ENTRY_ALLOWLIST.size).toBe(0);
  });

  it("the CLI really runs and exits 0 on this tree", () => {
    // The form-class-literal lesson: a guard that is never invoked is a
    // no-op. Spawn the real entry instead of trusting the export.
    const r = spawnSync(process.execPath, [resolve("script/check/cli-entry.mjs")], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(r.stdout).not.toContain("violation");
    expect(r.status).toBe(0);
  });

  it("is wired into the lint chain before eslint", () => {
    // An unwired guard is the form-class-literal no-op again: assert the
    // package.json step exists and runs before eslint can hide its exit code.
    const pkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const lint = pkg.scripts.lint;
    expect(lint).toContain("node script/check/cli-entry.mjs");
    expect(lint.indexOf("eslint")).toBeGreaterThan(lint.indexOf("cli-entry"));
  });

  it("the CLI honors an explicit root argument", () => {
    // An ignored root would silently scan the repo instead and exit 0; an
    // empty tree must hit the scan floor and exit 1.
    const dir = mkdtempSync(join(tmpdir(), "cli-entry-"));
    const r = spawnSync(
      process.execPath,
      [resolve("script/check/cli-entry.mjs"), dir],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    rmSync(dir, { recursive: true, force: true });
    expect(r.stderr).toContain("floor");
    expect(r.status).toBe(1);
  });
});

describe("cli-entry guard: rejected shapes", () => {
  it.each([
    ["V1 pathToFileURL(process.argv[1])", V1, 1],
    ["V2 pathToFileURL(process.argv[1] ?? '')", V2, 1],
    ["V3 hand-built file:// URL", V3, 2],
    ["V4 basename equality", V4, 1],
    ["V5 endsWith(name)", V5, 1],
    ["V6 runCli predicate", V6, 1],
    ["V7 local isMain", V7, 1],
  ])("flags %s", (_label, source, expected) => {
    expect(checkSource(source)).toHaveLength(expected);
  });

  it("flags process.argv destructuring", () => {
    const hits = checkSource("const [, entry] = process.argv;\n");
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(1);
  });

  it("flags a whole-vector alias once its [1] is read", () => {
    const hits = checkSource("const argv = process.argv;\nconst entry = argv[1];\n");
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(2);
  });

  it("flags .at(1)", () => {
    expect(checkSource("const entry = process.argv.at(1);\n")).toHaveLength(1);
  });

  it("flags process.argv[1] with no enclosing call", () => {
    const hits = checkSource("const entry = process.argv[1];\n");
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(1);
  });

  it("flags isEntry with the arguments swapped", () => {
    expect(checkSource(ALLOWED_SWAPPED)).toHaveLength(1);
  });

  it("flags runCli with the entry as its first argument", () => {
    expect(checkSource("runCli(process.argv[1]);\n")).toHaveLength(1);
  });

  it("flags a runCli whose body has no braces", () => {
    expect(checkSource("const runCli = (argv, entry) => 0;\n")).toHaveLength(1);
  });

  it("flags a runCli whose body is not closed", () => {
    const src = "const runCli = (argv, entry) => {\n  process.exitCode = 0;\n";
    expect(checkSource(src)).toHaveLength(1);
  });

  it("flags a runCli whose parameter list is not closed", () => {
    const src = "const runCli = (argv, entry => {\n  process.exitCode = 0;\n};\n";
    expect(checkSource(src)).toHaveLength(1);
  });
});

describe("cli-entry guard: accepted shapes", () => {
  it("accepts isEntry(import.meta.url, process.argv[1])", () => {
    expect(checkSource(ALLOWED)).toEqual([]);
  });

  it("accepts runCli data arguments", () => {
    expect(checkSource(ALLOWED_RUN_CLI)).toEqual([]);
  });

  it("accepts process.argv.slice(2) and other argv indexes", () => {
    expect(
      checkSource(
        'const argv = process.argv.slice(2);\nconst root = process.argv[2] ?? ".";\n',
      ),
    ).toEqual([]);
  });

  it("accepts passing the whole vector through", () => {
    // Not entry detection; the alias-tracking rule is what covers [1] later.
    expect(checkSource("consume(process.argv);\n")).toEqual([]);
  });

  it("ignores comments and string/template contents", () => {
    const src = [
      "// if (process.argv[1]) run();",
      'const msg = "process.argv[1]";',
      "const tpl = `process.argv[1]`;",
      "/* process.argv[1] */",
      "",
    ].join("\n");
    expect(checkSource(src)).toEqual([]);
  });

  it("does not mistake a quote inside a regex for a string", () => {
    // A naive masker flips parity here and stops seeing the real entry line.
    const src = `const Q = /["']/;\n${V1}`;
    expect(checkSource(src)).toHaveLength(1);
  });
});

describe("cli-entry guard: masking", () => {
  it("keeps length and newlines", () => {
    const src = 'const a = "x y";\nconst b = 2;\n';
    const masked = maskCode(src);
    expect(masked).toHaveLength(src.length);
    expect(masked.split("\n")).toHaveLength(src.split("\n").length);
    expect(masked).toContain("const a =");
    expect(masked).toContain("const b = 2;");
  });

  it("recovers from an unterminated regex at end of line", () => {
    // Without the newline escape hatch the regex frame would mask the rest of
    // the file and every later rule would silently see nothing.
    const src = "const re = /abc\nconst after = 1;\n";
    expect(maskCode(src)).toContain("const after = 1;");
  });

  it("recovers from an unterminated string at end of line", () => {
    const src = 'const s = "abc\nconst after = 1;\n';
    expect(maskCode(src)).toContain("const after = 1;");
  });

  it("masks a regex that starts the file", () => {
    // No preceding token: the start of input is a regex position.
    expect(maskCode("/abc/.test(x);\n")).toContain(".test(x);");
  });
});

describe("cli-entry guard: main", () => {
  const cleanTree = (n: number): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `script/f${i}.mjs`,
        // Shaped like a real script: the exit-convention rules also require the
        // shared wire to be in use, so a tree of bare modules would trip the
        // users floor before the case under test.
        'import { runCli } from "../arg-parser.mjs";\nconst main = () => 0;\nrunCli(main, import.meta.url);\n',
      ]),
    );

  it("returns 0 on the real tree", () => {
    expect(main(REPO_ROOT)).toBe(0);
  });

  it("prints violations and returns 1 on a bad tree above the floor", () => {
    withTree({ ...cleanTree(SCANNED_FILES_FLOOR), "script/bad.mjs": V1 }, dir => {
      expect(main(dir)).toBe(1);
    });
  });

  it("reports a stale allowlist entry and returns 1", () => {
    withTree(cleanTree(SCANNED_FILES_FLOOR), dir => {
      const allow = new Map([["script/gone.mjs", "reason"]]);
      expect(main(dir, allow)).toBe(1);
    });
  });

  it("runs main in-process when argv[1] is this module", async () => {
    // The one line a normal import cannot reach; the spawn test covers the
    // child process, this covers the true side of the entry condition.
    const dir = mkdtempSync(join(tmpdir(), "cli-entry-"));
    for (const [rel, content] of Object.entries(cleanTree(SCANNED_FILES_FLOOR))) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const prev = process.exitCode;
    process.exitCode = 0;
    try {
      await runScript("#script/check/cli-entry.mjs", ["node", SELF, dir]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("defaults the root to cwd when argv[2] is absent", async () => {
    const prev = process.exitCode;
    process.exitCode = 0;
    try {
      await runScript("#script/check/cli-entry.mjs", ["node", SELF]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = prev;
    }
  });
});

describe("cli-entry guard: allowlist is neither stale nor decorative", () => {
  const TREE = {
    "script/sub/bad.mjs": V1,
    "script/ok.mjs": "export const x = 1;\n",
  };

  it("skips an allowlisted file", () => {
    withTree(TREE, dir => {
      const allow = new Map([["script/sub/bad.mjs", "cannot follow the rule"]]);
      const { violations, stale } = scanCliEntry(dir, allow);
      expect(violations).toEqual([]);
      expect(stale).toEqual([]);
    });
  });

  it("reports an allowlist entry whose file is gone", () => {
    withTree(TREE, dir => {
      const allow = new Map([["script/gone.mjs", "reason"]]);
      expect(scanCliEntry(dir, allow).stale).toEqual(["script/gone.mjs"]);
    });
  });

  it("reports an allowlist entry whose file is clean", () => {
    withTree(TREE, dir => {
      const allow = new Map([["script/ok.mjs", "reason"]]);
      expect(scanCliEntry(dir, allow).stale).toEqual(["script/ok.mjs"]);
    });
  });

  it("main fails a tree below the scan floor", () => {
    // Two files is a working walk but not a real script tree: the floor is
    // what turns a broken walk into RED instead of green.
    withTree(TREE, dir => {
      expect(main(dir)).toBe(1);
    });
  });

  it("main fails an empty tree", () => {
    withTree({}, dir => {
      expect(main(dir)).toBe(1);
    });
  });
});

describe("CLI exit and runCli convergence (relational)", () => {
  // The guard itself is a lint step (script/check/cli-entry.mjs), so these
  // assertions drive its exported scanner instead of a second walk: one source
  // for "which files are scripts" and for both rules.
  const SCAN = scanExitConvergence(REPO_ROOT);
  const reported = (re: RegExp): string[] =>
    SCAN.violations.filter(v => re.test(v.message)).map(v => `${v.file}:${v.line}`);

  it("is a real scan: the walk covers the whole script tree", () => {
    // 57 modules today; the floor stays well below the count so adding a
    // script is green while a broken walk (0 files) is RED.
    expect(SCAN.scanned.length).toBeGreaterThanOrEqual(50);
    expect(SCAN.scanned).toContain("script/arg-parser.mjs");
    expect(SCAN.scanned).toContain("script/check/persistence-bench.mjs");
  });

  it("no script calls process.exit; the verdict lands on process.exitCode", () => {
    // process.exit() kills the process where it stands, so every statement
    // after it is dead. The migration replaced each call with a return code,
    // which only stays equivalent while no call comes back.
    expect(reported(/process\.exit/)).toEqual([]);
  });

  it("only script/arg-parser.mjs defines runCli; every other module imports it", () => {
    // A local copy is a second wire: it can drift on argv defaults, on the
    // exitCode contract, or on the throw handling, and nothing would catch it.
    expect(reported(/local runCli/)).toEqual([]);
  });

  it("the shared wire is really used: the migrated modules call it", () => {
    // Guards the other direction: deleting every runCli call would leave the
    // two assertions above green while every entry stopped reporting its code.
    expect(SCAN.users).toBeGreaterThanOrEqual(RUN_CLI_USERS_FLOOR);
  });

  it("teeth: an injected process.exit is reported, in the owner too", () => {
    withTree(
      {
        "script/arg-parser.mjs": "process.exit(1);\n",
        "script/b.mjs": "process.exit(0);\n",
      },
      dir => {
        const exits = scanExitConvergence(dir).violations.filter(v =>
          /process\.exit/.test(v.message),
        );
        expect(exits.map(v => v.file).sort()).toEqual([
          "script/arg-parser.mjs",
          "script/b.mjs",
        ]);
      },
    );
  });

  it("teeth: a local runCli outside arg-parser.mjs is reported, inside it is not", () => {
    withTree(
      {
        "script/arg-parser.mjs": "const runCli = (main, selfUrl) => main(selfUrl);\n",
        "script/c.mjs": "function runCli(argv) { return argv; }\n",
      },
      dir => {
        expect(scanExitConvergence(dir).violations.map(v => v.file)).toEqual([
          "script/c.mjs",
        ]);
      },
    );
  });
});
