// test/js/guard/script-naming.test.ts — the script/ toolchain naming guard.
//
// Guards the naming shape of the build/check/tool scripts under script/. The
// rules are the machine-checkable core of the s4w8/s4w12/s4w14 script-naming
// adjudication, one guard (not three): every rule below scans the real tree and
// reports a file:line + reason, so a rename that fixes one violation makes its
// allowlist entry stale and the guard fails until the entry is removed. A new
// script or a renamed constant is reviewed by the same rules.
//
// Rule set:
//   RULE 1  module-level const regex → name ends with `_RE` and never starts
//           with `RE_` (regex literals are shape-in-name; the `<DOMAIN>_ROLE_RE`
//           convention is the same rule). /…/ is unambiguous, so no allowlist.
//   RULE 2  module-level const object/array/Set table (a literal `{…}`/`[…]` or
//           `new Set(…)`) → UPPER_SNAKE. A camelCase constant table is a second
//           spelling of a data constant and drifts.
//   RULE 3  a module-level UPPER_SNAKE const never holds a function (verb names
//           only for functions): `const RUN = () => …` is an all-caps verb.
//   RULE 4  a module-level `new Map()`/`new WeakMap()` is judged by mutation:
//           a mutable cache (a `.set/.delete/.clear` appears) stays camelCase,
//           a read-only constant map (never mutated) stays UPPER_SNAKE. This is
//           the "mutable state is camelCase, static data is UPPER_SNAKE" rule.
//   RULE 5  a module-level const string holding a repo-relative path
//           (`foliplus/`, `script/`, `doc/`, `test/`, `./`, `../`) or a known
//           file extension → name ends with `_FILE`/`_PATH`/`_REL`. A URL
//           (`://`) is not a file path and is never flagged.
//   RULE 6  no script defines a local `parseArgs`: a local CLI wrapper is
//           `parse<Module>Args`, and the one shared arg-parser module is the
//           single place `parseArgs` may be defined and exported.
//   RULE 7  a function whose every `return` is a `true`/`false` literal carries
//           an is/has/are/can prefix. This is the machine-checkable core of the
//           boolean-prefix convention (a function whose returns are boolean
//           *expressions* cannot be proven boolean without type info and is a
//           follow-up pass); <Name>OrNull is the one allowed non-prefixed shape.
//
// Allowlist: one row per current violation (a file:line key) with the reason it
// is not yet renamed. Each row is a burn-down entry: the tree scan must still
// report a violation at that key, or the row is stale and the guard fails. The
// rows name the s4w10/s4w12/s4w14 script rename batches as the owner of the
// cleanup, so landing those batches updates this table instead of silently
// leaving a dead entry.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, relative } from "path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

const UPPER = /^[A-Z][A-Z0-9_]*$/;
const BOOLEAN_PREFIX = /^(is|has|are|can|should)/;

/** Every .mjs module under `root/script/`, in deterministic order. */
const scriptModules = (root: string): string[] => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "sonda") {
        continue;
      }
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".mjs")) files.push(p);
    }
  };
  walk(join(root, "script"));
  return files.sort();
};

/** The full initializer of a module-level `const NAME = …`, balanced across
 *  lines and skipping strings/comments, so a multi-line object/array/regex is
 *  classified by what it actually is. */
const initializerOf = (lines: string[], i: number): string => {
  const first = lines[i];
  const eq = first.indexOf("=");
  let depth = 0;
  let inStr: string | null = null;
  let esc = false;
  let text = "";
  let j = i;
  let idx = eq + 1;
  while (idx < first.length && /\s/.test(first[idx])) idx += 1;
  const isDelim = (c: string): boolean => c === "{" || c === "[" || c === "(";
  const isClose = (c: string): boolean => c === "}" || c === "]" || c === ")";
  for (let guard = 0; guard < 300 && j < lines.length; guard += 1) {
    const line = j === i ? first : lines[j];
    for (let k = idx; k < line.length; k += 1) {
      const c = line[k];
      if (inStr) {
        text += c;
        if (esc) {
          esc = false;
          continue;
        }
        if (c === "\\") {
          esc = true;
          continue;
        }
        if (c === inStr) inStr = null;
        continue;
      }
      if (c === "`" || c === "'" || c === '"') {
        inStr = c;
        text += c;
        continue;
      }
      if (c === "/" && line[k + 1] === "/") {
        break;
      }
      if (isDelim(c)) {
        depth += 1;
        text += c;
        continue;
      }
      if (isClose(c)) {
        depth -= 1;
        text += c;
        if (depth === 0) {
          // A `(` that closes the param list of `() => {}` or `function () {}`
          // is not the end of the initializer — the arrow/body follows. Peek
          // ahead for `=>` or `{` before treating depth 0 as the statement end.
          const rest = line.slice(k + 1).replace(/^\s+/, "");
          if (c === ")" && /^(?:=>|\{)/.test(rest)) {
            continue;
          }
          return text;
        }
        continue;
      }
      text += c;
    }
    j += 1;
    idx = 0;
  }
  return text;
};

type ConstKind =
  | "regex"
  | "object"
  | "array"
  | "set"
  | "map"
  | "weakmap"
  | "function"
  | "string"
  | "number"
  | "other";

const kindOf = (text: string): ConstKind => {
  if (/^\//.test(text)) {
    return "regex";
  }
  if (/^\{/.test(text)) {
    return "object";
  }
  if (/^\[/.test(text)) {
    return "array";
  }
  if (/^new\s+WeakMap\s*\(/.test(text)) {
    return "weakmap";
  }
  if (/^new\s+Map\s*\(/.test(text)) {
    return "map";
  }
  if (/^new\s+Set\s*\(/.test(text)) {
    return "set";
  }
  if (
    /^(async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(text) ||
    /^function\b/.test(text) ||
    /^async\s+function/.test(text)
  ) {
    return "function";
  }
  if (/^["']/.test(text)) {
    return "string";
  }
  if (/^\d/.test(text)) {
    return "number";
  }
  return "other";
};

/** The body of a function/arrow whose `{` opens at `(startLine, startCol)`,
 *  brace-balanced across lines. Returns "" when the body is an expression
 *  (no brace) or unclosed. */
const functionBodyOf = (
  lines: string[],
  startLine: number,
  startCol: number,
): string => {
  let depth = 0;
  let inStr: string | null = null;
  let esc = false;
  let started = false;
  let text = "";
  for (let j = startLine; j < lines.length; j += 1) {
    const line = lines[j];
    for (let k = j === startLine ? startCol : 0; k < line.length; k += 1) {
      const c = line[k];
      if (inStr) {
        text += c;
        if (esc) {
          esc = false;
          continue;
        }
        if (c === "\\") {
          esc = true;
          continue;
        }
        if (c === inStr) inStr = null;
        continue;
      }
      if (c === "`" || c === "'" || c === '"') {
        inStr = c;
        text += c;
        continue;
      }
      if (c === "/" && line[k + 1] === "/") {
        break;
      }
      if (c === "{") {
        depth += 1;
        started = true;
        text += c;
        continue;
      }
      if (c === "}") {
        depth -= 1;
        if (started && depth === 0) {
          return text;
        }
        text += c;
        continue;
      }
      if (started) text += c;
    }
    if (started && depth === 0) {
      break;
    }
  }
  return text;
};

/** `file:line` for every module-level naming violation under `root/script/`.
 *  Each string is `<rel>:<line>: <reason>` and is what the allowlist keys off. */
export const scanScriptNaming = (root: string): string[] => {
  const problems: string[] = [];
  for (const file of scriptModules(root)) {
    const rel = relative(root, file).replaceAll("\\", "/");
    const src = readFileSync(file, "utf8");
    const lines = src.split("\n");

    for (let i = 0; i < lines.length; i += 1) {
      if (
        /^const\s+parseArgs\s*=/.test(lines[i]) ||
        /^function\s+parseArgs\s*\(/.test(lines[i])
      ) {
        problems.push(`${rel}:${i + 1}: local parseArgs (use parse<Module>Args)`);
      }
    }

    for (let i = 0; i < lines.length; i += 1) {
      const decl = /^const\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
      if (!decl) {
        continue;
      }
      const name = decl[1];
      const init = initializerOf(lines, i);
      const kind = kindOf(init);
      const upper = UPPER.test(name);

      if (kind === "regex" && (!/_RE$/.test(name) || /^RE_/.test(name))) {
        problems.push(
          `${rel}:${i + 1}: regex constant ${name} must end with _RE and not start with RE_`,
        );
      }
      if (["object", "array", "set"].includes(kind) && !upper) {
        problems.push(`${rel}:${i + 1}: constant table ${name} must be UPPER_SNAKE`);
      }
      if (kind === "function" && upper) {
        problems.push(
          `${rel}:${i + 1}: UPPER_SNAKE ${name} holds a function (verb names only for functions)`,
        );
      }
      if (kind === "map" || kind === "weakmap") {
        const mutated = new RegExp(`\\b${name}\\.(set|delete|clear)\\s*\\(`).test(src);
        if (mutated && upper) {
          problems.push(`${rel}:${i + 1}: mutable cache ${name} must be camelCase`);
        }
        if (!mutated && !upper) {
          problems.push(`${rel}:${i + 1}: constant map ${name} must be UPPER_SNAKE`);
        }
      }
      if (kind === "string") {
        const value = init.replace(/^["']|["']$/g, "");
        const isUrl = value.includes("://");
        const isPath =
          /^(foliplus\/|script\/|doc\/|test\/|\.\.?\/)/.test(value) ||
          /\.(mjs|ts|js|py|json|css|md)$/.test(value);
        if (isPath && !isUrl && !/_FILE$|_PATH$|_REL$/.test(name)) {
          problems.push(
            `${rel}:${i + 1}: path constant ${name} must end with _FILE/_PATH/_REL`,
          );
        }
      }
    }
    for (let i = 0; i < lines.length; i += 1) {
      const decl = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(lines[i]);
      let name: string | null = decl?.[1] ?? null;
      let bodyCol = lines[i].indexOf("{");
      if (!decl) {
        const arrow =
          /^const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{?/.exec(
            lines[i],
          ) ??
          /^const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/.exec(lines[i]);
        if (arrow) {
          name = arrow[1];
          bodyCol = lines[i].indexOf("{");
        }
      }
      if (!name || bodyCol < 0) {
        continue;
      }
      const body = functionBodyOf(lines, i, bodyCol);
      if (!body) {
        continue;
      }
      const returns = [...body.matchAll(/\breturn\s+([^;\n]+)[;]?/g)]
        .map(m => m[1].trim())
        .filter(Boolean);
      if (
        returns.length > 0 &&
        returns.every(r => /^(true|false)$/.test(r)) &&
        !BOOLEAN_PREFIX.test(name) &&
        !/OrNull$/.test(name)
      ) {
        problems.push(
          `${rel}:${i + 1}: boolean function ${name} must start with is/has/are/can`,
        );
      }
    }
  }
  return problems;
};

/** One row per current violation: file:line → why it is not renamed yet. A row
 *  is a burn-down entry; when the named batch renames the constant, the row
 *  stops matching a live violation and the guard fails (stale assertion). */
const SCRIPT_NAMING_ALLOWLIST: Record<string, string> = {
  "script/args.mjs:43":
    "the shared arg-parser: parseArgs is its export (the single place the rule permits); it is being renamed to script/arg-parser.mjs by s4w3-14",
  "script/build/bundle-size-check.mjs:165":
    "local parseArgs wrapper around the shared parser; rename to parseBundleSizeCheckArgs is tracked by the s4w12/s4w14 script rename batch",
  "script/build/emit-whitespace.mjs:24":
    "repo-relative file path constant; the _FILE suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
  "script/build/emit-whitespace.mjs:25":
    "repo-relative file path constant; the _FILE suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
  "script/build/source-hash.mjs:53":
    "repo-relative file path constant; the _FILE suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
  "script/check/cli-entry.mjs:82":
    "repo-relative file path constant; the _FILE suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
  "script/check/control-inset.mjs:35":
    "repo-relative file path constant; the _FILE suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
  "script/check/event-origin.mjs:62":
    "repo-relative directory path constant; the _PATH suffix cleanup is tracked by the s4w12/s4w14 path-constant batch",
};

describe("script naming", () => {
  it("scans a real tree (the walk cannot silently empty)", () => {
    expect(scriptModules(ROOT).length).toBeGreaterThanOrEqual(30);
    expect(scanScriptNaming(ROOT).length).toBeGreaterThan(0);
  });

  it("the tree has no un-allowlisted naming violation", () => {
    const live = scanScriptNaming(ROOT);
    const unexcused = live.filter(
      problem =>
        !Object.keys(SCRIPT_NAMING_ALLOWLIST).some(key =>
          problem.startsWith(`${key}:`),
        ),
    );
    expect(unexcused, unexcused.join("\n")).toEqual([]);
  });

  it("every allowlist row is a live violation (no stale rows)", () => {
    const live = scanScriptNaming(ROOT);
    const stale = Object.keys(SCRIPT_NAMING_ALLOWLIST).filter(
      key => !live.some(problem => problem.startsWith(`${key}:`)),
    );
    expect(
      stale,
      `allowlist rows no longer match a violation (remove or repoint them): ${stale.join(", ")}`,
    ).toEqual([]);
  });

  it("RED: a regex constant without _RE is reported", () => {
    const dir = probeTree({ "script/a.mjs": "const BAD_X = /x/;\n" });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: regex constant BAD_X must end with _RE and not start with RE_",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: a camelCase constant table is reported", () => {
    const dir = probeTree({ "script/a.mjs": "const badTable = { a: 1 };\n" });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: constant table badTable must be UPPER_SNAKE",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: an UPPER_SNAKE const holding a function is reported", () => {
    const dir = probeTree({ "script/a.mjs": "const RUN = () => {};\n" });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: UPPER_SNAKE RUN holds a function (verb names only for functions)",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: a mutable UPPER_SNAKE map cache is reported", () => {
    const dir = probeTree({
      "script/a.mjs": "const CACHE = new Map();\nCACHE.set('x', 1);\n",
    });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: mutable cache CACHE must be camelCase",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: a path constant without _FILE/_PATH/_REL is reported", () => {
    const dir = probeTree({ "script/a.mjs": 'const DEST = "script/build/x.mjs";\n' });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: path constant DEST must end with _FILE/_PATH/_REL",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: a local parseArgs is reported", () => {
    const dir = probeTree({ "script/a.mjs": "const parseArgs = argv => argv;\n" });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: local parseArgs (use parse<Module>Args)",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: a boolean function without an is/has/are/can prefix is reported", () => {
    const dir = probeTree({ "script/a.mjs": "const done = () => { return true; };\n" });
    try {
      expect(scanScriptNaming(dir)).toEqual([
        "script/a.mjs:1: boolean function done must start with is/has/are/can",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** A throwaway tree with a script/ subdir, so the scan has a real target. */
const probeTree = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "script-naming-"));
  for (const [rel, content] of Object.entries(files)) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
};
