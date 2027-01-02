// script/check/source-scan — one shared source scanner for the class/literal guards: source walking and const object-literal parsing.
//
// Every guard used to carry its own copy of "walk the tree" (and several spell
// the object-map parser differently), so a drift in one guard's reading of the
// source could hide a violation another guard caught. This module owns the tree
// and object-literal primitives the guards share:
//
//   - collectSources(dir, opts): recursive walk returning source files,
//     honouring a suffix allow-list and a skip-dir set;
//   - parseClassDefs(src): parse every `const NAME = { ... }` owner map
//     (single-line, multi-line and nested) plus every file-level
//     `const NAME = "..."` named const, into {token, key, owner, line} sites.
//
// `maskComments` is re-exported from lexical-mask.mjs for existing callers;
// the lexical state machine itself has one owner there.
//
// The object-literal parser is deliberately tolerant: it brace-matches the
// declaration and collects every `KEY: "value"` string entry inside it at any
// nesting depth, attributing them to the enclosing const. Composite values
// ("a foliplus-x foliplus-y") and selector strings (".foliplus-x") are still
// single strings — the caller decides what counts as a token, so a composite
// never accidentally claims one of its parts. Like the predecessor, only a
// column-0 `const` / `export const` declaration is an owner site, so a
// function-local map is not misread as a class vocabulary.
import { maskComments } from "./lexical-mask.mjs";
import fs from "node:fs";
import path from "node:path";

/** Directories no source guard reads: dependencies, build output, the virtual
 *  env, git, coverage and agent worktrees. One definition for every guard. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".venv",
  ".git",
  "coverage",
  ".agents",
]);

/** A single foliplus class token, exactly. */
const TOKEN_RE = /^foliplus-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Recursively collect source files under `dir`, skipping `skipDirs`.
 *
 * @param {string} dir
 * @param {{
 *   suffixes?: string[],
 *   skipDirs?: Set<string>,
 *   out?: string[],
 *   missing?: "throw" | "empty",
 * }} [options]
 * @returns {string[]}
 */
const collectSources = (
  dir,
  {
    suffixes = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"],
    // Every guard wants the same ignore set. A caller that really scans a tree
    // containing dependencies/outputs (the browser-probe corpus) passes its
    // own set explicitly instead of silently walking node_modules.
    skipDirs = SKIP_DIRS,
    out = [],
    // A missing or unreadable directory is an input error, not an empty tree:
    // returning [] let a guard with a wrong root pass green. An optional probe
    // opts into the old behavior (ENOENT only - a permission error still
    // throws).
    missing = "throw",
  } = {},
) => {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (missing === "empty" && err.code === "ENOENT") return out;
    throw new Error(`collectSources: cannot read ${dir} (${err.code ?? err.message})`);
  }
  for (const entry of entries) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSources(full, { suffixes, skipDirs, out, missing });
    } else if (suffixes.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
};

const IDENT_RE = /[A-Za-z_$][\w$]*/;

/** Walk the standard `.ts` production tree: every `.ts` file under `dir`,
 *  skipping the shared ignore set. The engine is `collectSources`; this is
 *  the one name every TypeScript guard imports. */
const walkTs = (dir, opts = {}) =>
  collectSources(dir, { suffixes: [".ts"], skipDirs: SKIP_DIRS, ...opts });

/** Walk a directory and return source files (all code extensions, plus
 *  `opts.suffixes` when given), skipping the shared ignore set. */
const walkSources = (dir, opts = {}) =>
  collectSources(dir, { skipDirs: SKIP_DIRS, ...opts });

/** Line number (1-based) of the absolute `index` in `src`. */
const lineAt = (src, index) => src.slice(0, index).split("\n").length;

/**
 * Parse every column-0 `const NAME = { ... }` object literal (optionally
 * `export`ed, optionally `as const`) and every column-0
 * `const NAME = "..."` named const into owner sites.
 *
 * @returns {{token: string, key: string, owner: string, line: number}[]}
 */
const parseClassDefs = source => {
  const code = maskComments(source);
  const sites = [];

  // Object maps: `const NAME = {` / `export const NAME = {` at column 0.
  const mapRe = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*\{/gm;
  let m;
  while ((m = mapRe.exec(code)) !== null) {
    const owner = m[1];
    const open = m.index + m[0].length - 1; // index of '{'
    let depth = 0;
    let close = -1;
    for (let i = open; i < code.length; i += 1) {
      const ch = code[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        i += 1;
        while (i < code.length && code[i] !== q) {
          if (code[i] === "\\") i += 1;
          i += 1;
        }
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) continue;
    const body = code.slice(open + 1, close);
    let j = 0;
    while (j < body.length) {
      const ch = body[j];
      if (ch === '"' || ch === "'") {
        const q = ch;
        j += 1;
        while (j < body.length && body[j] !== q) {
          if (body[j] === "\\") j += 1;
          j += 1;
        }
        j += 1;
        continue;
      }
      if (ch === "{" || ch === "}") {
        j += 1;
        continue;
      }
      if (IDENT_RE.test(ch)) {
        const idMatch = body.slice(j).match(IDENT_RE);
        const key = idMatch[0];
        let k = j + key.length;
        while (k < body.length && /\s/.test(body[k])) k += 1;
        if (body[k] === ":") {
          let v = k + 1;
          while (v < body.length && /\s/.test(body[v])) v += 1;
          if (body[v] === '"') {
            let s = v + 1;
            while (s < body.length && body[s] !== '"') {
              if (body[s] === "\\") s += 1;
              s += 1;
            }
            const value = body.slice(v + 1, s);
            if (TOKEN_RE.test(value)) {
              sites.push({
                token: value,
                key,
                owner,
                line: lineAt(code, open + 1 + j),
              });
            }
            j = s + 1;
            continue;
          }
        }
        j = k;
        continue;
      }
      j += 1;
    }
  }

  // File-level named consts: `const X = "..."` / `export const X = "...";`.
  const namedRe = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*"([^"]+)"\s*;\s*$/gm;
  while ((m = namedRe.exec(code)) !== null) {
    if (TOKEN_RE.test(m[2])) {
      sites.push({ token: m[2], key: m[1], owner: m[1], line: lineAt(code, m.index) });
    }
  }

  return sites;
};

/**
 * Required CONFIG fields are written by Python on every page; a JS-side
 * default on one is dead code hiding a Python/JS default drift. This is the
 * ONE scanner for that shape family: dot / bracket access, optional-chain
 * calls, destructuring defaults, and the default operators (??, ??=, ||,
 * undefined / false comparisons). Comments and template literals are stripped
 * first, so a `//` inside a template URL cannot swallow the code after it.
 */
const DEFAULT_IDIOM_RE =
  /\b(?:CONFIG|config)\s*(?:\.\s*([a-z_]\w*)|\[\s*["']([a-z_]\w*)["']\s*\])(?:\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*\s*(?:\([^()]*\))?)*\s*(\?\?=?|\|\||===?\s*undefined|!==?\s*undefined|!==\s*false|===\s*false)/g;
const DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:CONFIG|config)\b/g;
const DESTRUCTURE_KEY_RE = /^\s*([a-z_]\w*)\s*(?::\s*[A-Za-z_$][\w$]*)?\s*=/;

const findDefaultIdioms = (source, required) => {
  const code = maskComments(source);
  const hits = [];
  for (const match of code.matchAll(DEFAULT_IDIOM_RE)) {
    const key = match[1] ?? match[2];
    if (!required.has(key)) continue;
    const line = lineAt(code, match.index);
    hits.push({ key, operator: match[3].trim(), line });
  }
  for (const match of code.matchAll(DESTRUCTURE_RE)) {
    const line = lineAt(code, match.index);
    for (const part of match[1].split(",")) {
      const field = part.match(DESTRUCTURE_KEY_RE);
      if (!field || !required.has(field[1])) continue;
      hits.push({ key: field[1], operator: "destructure default", line });
    }
  }
  return hits;
};

export {
  SKIP_DIRS,
  TOKEN_RE,
  collectSources,
  findDefaultIdioms,
  lineAt,
  parseClassDefs,
  maskComments,
  walkSources,
  walkTs,
};
