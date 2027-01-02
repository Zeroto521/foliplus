import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { maskNonCode } from "#script/check/lexical-mask.mjs";
import {
  SKIP_DIRS,
  TOKEN_RE,
  collectSources,
  findDefaultIdioms,
  maskComments,
  parseClassDefs,
} from "#script/check/source-scan.mjs";

/** The shared module owns the only SKIP_DIRS definition; every guard imports
 *  it. An entry here would pin a path + line for a copy that is still local,
 *  so it is stale (and RED) once that copy moves or leaves. Empty by design:
 *  the mechanism is exercised by the injected table in the RED probe. */
const LOCAL_SKIP_DIR_ALLOWED: Record<string, number> = {};

/** Every script that still declares its own SKIP_DIRS, or an allowance that no
 *  longer matches the file it was written for. */
const localSkipDirProblems = (
  sources: Record<string, string>,
  allowedByPath: Record<string, number> = LOCAL_SKIP_DIR_ALLOWED,
): string[] => {
  const problems: string[] = [];
  for (const [name, src] of Object.entries(sources)) {
    if (name === "source-scan.mjs") continue;
    const line = src.split("\n").findIndex(l => /^const SKIP_DIRS\b/.test(l)) + 1;
    const allowed = allowedByPath[name];
    if (line === 0) {
      if (allowed !== undefined) problems.push(`${name}: stale SKIP_DIRS allowance`);
      continue;
    }
    if (allowed === undefined) problems.push(`${name}: local SKIP_DIRS`);
    else if (allowed !== line) {
      problems.push(`${name}: SKIP_DIRS moved from ${allowed} to ${line}`);
    }
  }
  return problems.sort();
};

describe("TOKEN_RE", () => {
  it("accepts a plain foliplus class token", () => {
    expect(TOKEN_RE.test("foliplus-hidden")).toBe(true);
    expect(TOKEN_RE.test("foliplus-scheme-picker-row")).toBe(true);
  });

  it("rejects non-class strings", () => {
    expect(TOKEN_RE.test("hidden")).toBe(false);
    expect(TOKEN_RE.test("foliplus")).toBe(false);
    expect(TOKEN_RE.test("xfoliplus-hidden")).toBe(false);
    expect(TOKEN_RE.test("foliplus-Hidden")).toBe(false);
  });
});

/** Every script under script/check that still declares its own TOKEN_RE. */
const tokenReDefinitions = (sources: Record<string, string>): string[] =>
  Object.keys(sources)
    .filter(name => /^const TOKEN_RE\b/m.test(sources[name]))
    .sort();

describe("TOKEN_RE single source", () => {
  it("is defined once across the check scripts", () => {
    const dir = path.resolve("script/check");
    const sources = Object.fromEntries(
      readdirSync(dir)
        .filter(name => name.endsWith(".mjs"))
        .map(name => [name, readFileSync(path.join(dir, name), "utf8")]),
    );
    expect(tokenReDefinitions(sources)).toEqual(["source-scan.mjs"]);
  });

  it("RED: a second local definition is reported", () => {
    expect(
      tokenReDefinitions({
        "source-scan.mjs": "const TOKEN_RE = /x/;",
        "probe.mjs": "const TOKEN_RE = /x/;",
      }),
    ).toEqual(["probe.mjs", "source-scan.mjs"]);
  });
});

describe("maskComments", () => {
  it("replaces block comments with spaces, preserving newlines", () => {
    const src = "const A = 1;\n/* a\n   block */\nconst B = 2;\n";
    const out = maskComments(src);
    expect(out).toBe("const A = 1;\n    \n           \nconst B = 2;\n");
  });

  it("replaces line comments with spaces, preserving newlines", () => {
    const src = "const A = 1; // note\nconst B = 2;\n";
    const out = maskComments(src);
    expect(out).toBe("const A = 1;        \nconst B = 2;\n");
  });

  it("keeps a // inside a string literal (URL, data URI) as content", () => {
    const src = 'const URL = "https://example.com/a";\nconst B = 2;\n';
    expect(maskComments(src)).toBe(src);
  });

  it("keeps a /* inside a string literal as content", () => {
    const src = 'const X = "a /* b */ c";\nconst B = 2;\n';
    expect(maskComments(src)).toBe(src);
  });

  it("keeps a // inside a single-quoted string as content", () => {
    const src = "const X = 'a // b';\nconst B = 2;\n";
    expect(maskComments(src)).toBe(src);
  });

  it("keeps a // inside a template literal as content", () => {
    const src = "const url = `http://x`; const y = CONFIG.zoom ?? 15;\n";
    expect(maskComments(src)).toBe(src);
  });

  it("strips a real comment after a template literal", () => {
    const src = "const url = `http://x`; // note\nconst B = 2;\n";
    expect(maskComments(src)).toBe(src.replace("// note", "       "));
  });

  it("does not throw on a trailing escape in a quoted string or template", () => {
    const quoted = 'const x = "abc\\';
    const templated = "`abc\\";
    expect(maskComments(quoted)).toBe(quoted);
    expect(maskComments(templated)).toBe(templated);
  });
});

describe("collectSources", () => {
  const makeTree = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "source-scan-"));
    mkdirSync(path.join(dir, "a", "b"), { recursive: true });
    mkdirSync(path.join(dir, "skipme"), { recursive: true });
    writeFileSync(path.join(dir, "a", "one.ts"), "");
    writeFileSync(path.join(dir, "a", "two.js"), "");
    writeFileSync(path.join(dir, "a", "b", "three.mts"), "");
    writeFileSync(path.join(dir, "a", "b", "four.txt"), "");
    writeFileSync(path.join(dir, "skipme", "five.ts"), "");
    return dir;
  };

  it("collects matching suffixes recursively and skips skipDirs", () => {
    const dir = makeTree();
    try {
      const files = collectSources(dir, { skipDirs: new Set(["skipme"]) })
        .map(f => path.relative(dir, f).split(path.sep).join("/"))
        .sort();
      expect(files).toEqual(["a/b/three.mts", "a/one.ts", "a/two.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honours a custom suffix allow-list", () => {
    const dir = makeTree();
    try {
      const files = collectSources(dir, { suffixes: [".ts"] })
        .map(f => path.relative(dir, f).split(path.sep).join("/"))
        .sort();
      expect(files).toEqual(["a/one.ts", "skipme/five.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws for a missing directory (an input error, not an empty tree)", () => {
    // A silent [] here is how a guard with a wrong root passed green.
    expect(() =>
      collectSources(path.join(os.tmpdir(), "source-scan-missing-xyz")),
    ).toThrow(/cannot read .*source-scan-missing-xyz/);
  });

  it("returns [] for a missing directory only on the opt-in probe path", () => {
    expect(
      collectSources(path.join(os.tmpdir(), "source-scan-missing-xyz"), {
        missing: "empty",
      }),
    ).toEqual([]);
  });

  it("appends into an existing out array and returns that same array", () => {
    // Every migrated guard passes `out` down its recursive walk; the walker
    // must keep the caller's entries, append the collected files after them and
    // return the caller's array (never a fresh copy).
    const dir = makeTree();
    try {
      // A path outside the walked tree, so the walker neither collects nor
      // duplicates it — only the caller's own entry sits at index 0.
      const seed = path.join(path.dirname(dir), "already-collected.ts");
      const out = [seed];
      const files = collectSources(dir, { out });
      expect(files).toBe(out);
      expect(out[0]).toBe(seed);
      expect(
        out
          .slice(1)
          .map(f => path.relative(dir, f).split(path.sep).join("/"))
          .sort(),
      ).toEqual(["a/b/three.mts", "a/one.ts", "a/two.js", "skipme/five.ts"]);
      expect(new Set(out).size).toBe(out.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("findDefaultIdioms", () => {
  const required = new Set(["zoom"]);

  it("covers dot, bracket, optional-chain, destructuring and template-hidden defaults", () => {
    for (const source of [
      "const a = config.zoom ?? 15;",
      'const a = CONFIG["zoom"] ?? 15;',
      "const a = CONFIG.zoom?.valueOf() ?? 15;",
      "const { zoom = 15 } = CONFIG as ConfigLocate;",
      "const url = `http://x`; const a = config.zoom ?? 15;",
    ]) {
      expect(findDefaultIdioms(source, required), source).toHaveLength(1);
    }
  });

  it("ignores optional keys and commented-out defaults", () => {
    expect(findDefaultIdioms("const a = config.other ?? 15;", required)).toEqual([]);
    expect(findDefaultIdioms("// const a = config.zoom ?? 15;", required)).toEqual([]);
  });

  it("ignores a destructured key with no default value", () => {
    expect(findDefaultIdioms("const { zoom } = CONFIG;", required)).toEqual([]);
  });
});

describe("parseClassDefs", () => {
  it("parses a single-line map", () => {
    const sites = parseClassDefs('const X = { DOT: "foliplus-dot" };\n');
    expect(sites).toEqual([{ token: "foliplus-dot", key: "DOT", owner: "X", line: 1 }]);
  });

  it("parses a multi-line map with a camelCase key", () => {
    const sites = parseClassDefs(
      'const X = {\n  active: "foliplus-is-active",\n} as const;\n',
    );
    expect(sites).toEqual([
      { token: "foliplus-is-active", key: "active", owner: "X", line: 2 },
    ]);
  });

  it("parses nested object literals", () => {
    const src =
      'const X = {\n  DOT: "foliplus-dot",\n  NEST: {\n    B: "foliplus-b",\n  },\n};\n';
    const sites = parseClassDefs(src);
    expect(sites).toEqual([
      { token: "foliplus-dot", key: "DOT", owner: "X", line: 2 },
      { token: "foliplus-b", key: "B", owner: "X", line: 4 },
    ]);
  });

  it("ignores composite values and selector strings", () => {
    const src =
      'const X = {\n  COMBO: "foliplus-a foliplus-b",\n  SEL: ".foliplus-c",\n};\n';
    expect(parseClassDefs(src)).toEqual([]);
  });

  it("parses a file-level named const", () => {
    const sites = parseClassDefs('const HIDDEN_CLASS = "foliplus-hidden";\n');
    expect(sites).toEqual([
      { token: "foliplus-hidden", key: "HIDDEN_CLASS", owner: "HIDDEN_CLASS", line: 1 },
    ]);
  });

  it("parses an exported const map", () => {
    const sites = parseClassDefs('export const X = { DOT: "foliplus-dot" };\n');
    expect(sites).toEqual([{ token: "foliplus-dot", key: "DOT", owner: "X", line: 1 }]);
  });

  it("ignores a function-local map (not column-0)", () => {
    const src = 'function f() {\n  const X = { DOT: "foliplus-dot" };\n}\n';
    expect(parseClassDefs(src)).toEqual([]);
  });

  it("ignores comments naming a class", () => {
    const src =
      '// const X = { DOT: "foliplus-dot" };\nconst Y = { A: "foliplus-a" };\n';
    expect(parseClassDefs(src)).toEqual([
      { token: "foliplus-a", key: "A", owner: "Y", line: 2 },
    ]);
  });

  it("skips a map whose brace never closes", () => {
    expect(parseClassDefs('const X = { DOT: "foliplus-dot";\n')).toEqual([]);
  });
});

describe("SKIP_DIRS", () => {
  it("is one exact set, not a subset", () => {
    expect([...SKIP_DIRS].sort()).toEqual([
      ".agents",
      ".git",
      ".venv",
      "coverage",
      "dist",
      "node_modules",
    ]);
    // Exact: a guard that needs another directory adds it here (one source),
    // never as a local copy.
    expect(SKIP_DIRS.size).toBe(6);
  });

  it("has one definition across the check scripts", () => {
    const dir = path.resolve("script/check");
    const sources = Object.fromEntries(
      readdirSync(dir)
        .filter(name => name.endsWith(".mjs"))
        .map(name => [name, readFileSync(path.join(dir, name), "utf8")]),
    );
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    expect(localSkipDirProblems(sources)).toEqual([]);
  });

  it("RED: a second local definition and a stale allowance are reported", () => {
    const shared = 'const SKIP_DIRS = new Set(["node_modules"]);';
    expect(
      localSkipDirProblems({ "source-scan.mjs": shared, "probe.mjs": shared }),
    ).toEqual(["probe.mjs: local SKIP_DIRS"]);
    // The live table is empty, so the injected one proves the allowance paths:
    // a copy that left without its entry, and an entry whose line moved.
    const allowed = { "probe.mjs": 4 };
    expect(localSkipDirProblems({ "probe.mjs": "no definition" }, allowed)).toEqual([
      "probe.mjs: stale SKIP_DIRS allowance",
    ]);
    expect(
      localSkipDirProblems({ "probe.mjs": `// a\n// b\n${shared}` }, allowed),
    ).toEqual(["probe.mjs: SKIP_DIRS moved from 4 to 3"]);
  });
});

/** The shared walker is the only directory traversal in `script/check`: every
 *  file here still calling `readdirSync` is a guard this batch did not migrate
 *  (its own pull request owns it) or the walker's owner. Entries are exact: a
 *  new local walk, or an allowance whose file stopped walking, is RED. */
const LOCAL_WALK_ALLOWED: Record<string, string> = {
  "browser-probe.mjs": "walks every regular file, not only source suffixes",
};

/** Every script that still reads a directory directly, or an allowance that no
 *  longer matches a caller. */
const localWalkProblems = (sources: Record<string, string>): string[] => {
  const problems: string[] = [];
  for (const [name, src] of Object.entries(sources)) {
    if (name === "source-scan.mjs") continue;
    // Read code, not raw text: a comment or a string naming `readdirSync(` is
    // not a directory walk. maskNonCode blanks comments and string/regex
    // contents while keeping line numbers, so the scan still sees real calls.
    const uses = /\breaddirSync\s*\(/.test(maskNonCode(src));
    const allowed = LOCAL_WALK_ALLOWED[name] !== undefined;
    if (!uses) {
      if (allowed) problems.push(`${name}: stale walk allowance`);
      continue;
    }
    if (!allowed) problems.push(`${name}: local walk`);
  }
  for (const name of Object.keys(LOCAL_WALK_ALLOWED)) {
    if (!(name in sources)) problems.push(`${name}: allowed walk file is missing`);
  }
  return problems.sort();
};

describe("the shared walker", () => {
  it("collects the same sources as a deep read while skipping a directory", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "walk-"));
    try {
      mkdirSync(path.join(root, "keep"));
      mkdirSync(path.join(root, "node_modules"));
      writeFileSync(path.join(root, "keep", "a.ts"), "");
      writeFileSync(path.join(root, "node_modules", "b.ts"), "");
      writeFileSync(path.join(root, "c.ts"), "");
      expect(
        collectSources(root, { skipDirs: new Set(["node_modules"]) }).sort(),
      ).toEqual([path.join(root, "c.ts"), path.join(root, "keep", "a.ts")].sort());
      // The safe default is SKIP_DIRS: a caller must opt out to walk
      // node_modules.
      expect(collectSources(root).length).toBe(2);
      expect(collectSources(root, { skipDirs: new Set() }).length).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps every direct directory read in the allowed files", () => {
    const dir = path.resolve("script/check");
    const sources = Object.fromEntries(
      readdirSync(dir)
        .filter(name => name.endsWith(".mjs"))
        .map(name => [name, readFileSync(path.join(dir, name), "utf8")]),
    );
    expect(localWalkProblems(sources)).toEqual([]);
  });

  it("turns RED when a migrated script walks directories again", () => {
    expect(
      localWalkProblems({ "event-origin.mjs": "const files = readdirSync(dir);" }),
    ).toContain("event-origin.mjs: local walk");
  });

  it("does not count a comment or a string naming readdirSync as a walk", () => {
    const src = [
      "// the old code called readdirSync(dir)",
      'const note = "readdirSync(dir) is banned";',
      "const files = [];",
    ].join("\n");
    const sources = {
      "browser-probe.mjs": "const files = readdirSync(dir);",
      "event-origin.mjs": src,
    };
    expect(localWalkProblems(sources)).toEqual([]);
    expect(
      localWalkProblems({
        ...sources,
        "event-origin.mjs": "const files = readdirSync(dir);",
      }),
    ).toEqual(["event-origin.mjs: local walk"]);
  });

  it("turns RED on a stale walk allowance", () => {
    expect(localWalkProblems({ "browser-probe.mjs": "const files = [];" })).toContain(
      "browser-probe.mjs: stale walk allowance",
    );
  });
});
