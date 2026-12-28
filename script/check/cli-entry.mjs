#!/usr/bin/env node
// script/check/cli-entry — CLI entry detection has one source (args.isEntry), so no script can hand-roll a weaker check that silently skips its own lint step
/**
 * Guard: every "is this file the CLI entry?" decision in `script/**\/*.mjs`
 * goes through `isEntry()` from `script/args.mjs`.
 *
 * Why: `process.argv[1]` used to be compared by hand in 30 scripts in 7
 * shapes (`pathToFileURL(...).href === import.meta.url`, a hand-built
 * `file://${path}` URL, `basename` equality, `endsWith("<name>.mjs")`, a
 * per-file `runCli` predicate, a local `isMain`, ...). The shapes are not
 * equivalent: `basename`/`endsWith` accept a same-named copy in another
 * directory, the hand-built URL breaks on spaces, `#`, `?` and Unicode, and
 * one script defined `runCli` but never called it, so its step in the
 * `package.json` lint chain was a permanent no-op.
 *
 * Rule, over masked code (comments and string content blanked, line numbers
 * kept):
 *   - `process.argv.slice(...)` is the argument vector: allowed;
 *   - `process.argv[<n>]` for n other than 1 is not the entry: allowed;
 *   - `process.argv[1]` is allowed only as the whole argument of an
 *     `isEntry(...)` or `runCli(...)` call;
 *   - the one exception is `script/args.mjs`, which owns the wire and is the
 *     only module that may read the entry out of `process.argv[1]` (every
 *     other module receives it through `runCli`'s parameters);
 *   - any other `process.argv` use (destructuring, `.at(1)`, a method call) is
 *     a violation;
 *   - a whole-vector alias (`const argv = process.argv`) is tracked one
 *     level: `argv[1]` or a destructuring from `argv` is a violation;
 *   - a `runCli` that takes an `entry` parameter must gate on `isEntry()` in
 *     its body.
 *
 * The same wire implies two more rules, scanned in the same pass:
 *   - no `process.exit(` call: a script returns its code and lets `runCli`
 *     land it on `process.exitCode` (an exit kills the statements after it);
 *   - no local `runCli` definition outside `script/args.mjs`: a second wire
 *     can drift on argv defaults, on the exitCode contract, or on throws;
 *   - at least `RUN_CLI_USERS_FLOOR` modules must call the shared wire, so
 *     "nothing reports a code any more" is RED instead of vacuously green.
 *
 * allowlist: empty by design. An entry is only for a file that cannot follow
 * the rule, with the reason; a stale entry (file gone, or no longer a
 * violation) fails the guard.
 *
 * Known limits: only the literal `process.argv` spelling is tracked. Reaching
 * the vector through an alias of `process` itself (`const p = process;
 * p.argv[1]`) or through `globalThis` is not detected. Regex-vs-division is
 * decided from the preceding token, so an exotic regex position can still
 * confuse the masking. Do not do those things.
 *
 * Usage: node script/check/cli-entry.mjs [root]
 *   Prints each violation as file:line: message and exits 1 on any.
 */
import { isEntry } from "../args.mjs";
import { repoRoot, resolveScanRoot } from "../build/build-path.mjs";
import { maskNonCode } from "./lexical-mask.mjs";
import { report } from "./report.mjs";
import { SKIP_DIR, collectSources } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";

/** The token every rule below is about. Spelled once, as data. */
const ARGV_TOKEN = ["process", "argv"].join(".");

/** Calls that may receive process.argv[1] as a whole data argument. */
const ENTRY_ALLOWED_CALLEES = new Set(["isEntry", "runCli"]);

/** Minimum number of script modules the walk must find. Deliberately well
 *  below the real count (the walk prints `scanned.length` on failure), so
 *  adding/removing a script stays green while a broken walk (0 files) is
 *  RED instead of vacuously green. Do not pin the current count here: it
 *  drifts the moment a script is added (the old "53 today" was stale at
 *  57 within one audit cycle). */
const SCANNED_FILES_FLOOR = 40;

/** Files exempt from the rule. Empty by design; an entry must carry a reason
 *  and fails the guard once stale. */
const ENTRY_ALLOWLIST = new Map();

/** The single source of the entry decision. It is not an allowlist entry: the
 *  rule above is structural (only this module reads `process.argv[1]`), so a
 *  rename or move of args.mjs has to update it here. */
const ENTRY_OWNER = "script/args.mjs";

/** Every `script/**` module reports its verdict by returning a code, which the
 *  shared wire lands on `process.exitCode`. A raw `process.exit(` kills the
 *  process where it stands, so the statements after it are dead code that
 *  reads as if it runs. */
const EXIT_CALL_RE = /\bprocess\s*\.\s*exit\s*\(/g;

/** A local `runCli` is a second wire: it can drift on argv defaults, on the
 *  exitCode contract, or on the throw handling. Only `script/args.mjs` owns
 *  one; every other module imports it. */
const RUN_CLI_DEF_RE = /\b(?:const|function)\s+runCli\b/g;

/** Modules that must call the shared wire. The floor stays well below the real
 *  count (the failure prints it), so adding or removing a script stays green
 *  while "nothing calls runCli any more" is RED instead of vacuously green. */
const RUN_CLI_USERS_FLOOR = 20;

/** 1-based line of `index` in `text`. */
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

/** The innermost call `(` enclosing `index`, with its callee name. */
const enclosingCall = (code, index) => {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = code[i];
    if (ch === ")") depth += 1;
    else if (ch === "(") {
      if (depth === 0) {
        let j = i - 1;
        while (j >= 0 && /\s/.test(code[j])) j -= 1;
        const end = j + 1;
        while (j >= 0 && /[\w$]/.test(code[j])) j -= 1;
        return { name: code.slice(j + 1, end), open: i };
      }
      depth -= 1;
    }
  }
  return null;
};

/** The argument of the call opened at `open` containing `index`: its text, its
 *  slot, and every argument text of that call. */
const argumentAt = (code, open, index) => {
  let depth = 0;
  let start = open + 1;
  const segments = [];
  for (let i = open + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" && depth === 0) {
      segments.push([start, i]);
      break;
    } else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      segments.push([start, i]);
      start = i + 1;
    }
  }
  const slot = segments.findIndex(([s, e]) => index >= s && index < e);
  // `index` lies between the call's `(` and its matching `)`, so the segment
  // containing it always exists.
  return {
    text: code.slice(segments[slot][0], segments[slot][1]),
    slot,
    args: segments.map(([s, e]) => code.slice(s, e)),
  };
};

/** Index of the delimiter at `open` (one of `openCh`) matching its pair, or -1. */
const matchingDelimiter = (code, open, openCh, closeCh) => {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === openCh) depth += 1;
    else if (code[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/** Locate `runCli`'s parameter list and body brace. */
const findRunCli = code => {
  const decl = /\b(?:const\s+runCli\s*=\s*|function\s+runCli\s*)\(/.exec(code);
  if (!decl) return null;
  const open = decl.index + decl[0].length - 1;
  const close = matchingDelimiter(code, open, "(", ")");
  const params = code.slice(open + 1, close === -1 ? undefined : close);
  let i = close === -1 ? code.length : close + 1;
  while (i < code.length && /\s/.test(code[i])) i += 1;
  if (code.startsWith("=>", i)) i += 2;
  while (i < code.length && /\s/.test(code[i])) i += 1;
  return { params, bodyOpen: code[i] === "{" ? i : -1, index: decl.index };
};

/** A `runCli` that takes `entry` must delegate the decision to `isEntry`. */
const checkRunCli = code => {
  const decl = findRunCli(code);
  if (!decl || !/\bentry\b/.test(decl.params)) return [];
  const line = lineAt(code, decl.index);
  if (decl.bodyOpen === -1) {
    return [{ line, message: "runCli has no brace-matched body" }];
  }
  const close = matchingDelimiter(code, decl.bodyOpen, "{", "}");
  if (close === -1) {
    return [{ line, message: "runCli body is not a brace-matched block" }];
  }
  if (/\bisEntry\s*\(/.test(code.slice(decl.bodyOpen, close + 1))) return [];
  return [
    {
      line,
      message:
        "runCli takes an entry but decides by hand; gate with isEntry(selfUrl, entry)",
    },
  ];
};

/**
 * Check one module's source.
 * @param {string} source
 * @param {{ isEntryOwner?: boolean }} [o] `isEntryOwner: true` for `script/args.mjs` itself,
 *   the one module that may read `process.argv[1]` directly
 * @returns {{ line: number, message: string }[]}
 */
const checkSource = (source, { isEntryOwner = false } = {}) => {
  const code = maskNonCode(source);
  const hits = [];
  const aliases = new Set();

  for (
    let i = code.indexOf(ARGV_TOKEN);
    i !== -1;
    i = code.indexOf(ARGV_TOKEN, i + ARGV_TOKEN.length)
  ) {
    const line = lineAt(code, i);
    const after = code.slice(i + ARGV_TOKEN.length);
    if (/^\s*\.\s*slice\s*\(/.test(after)) continue;

    const indexed = /^\s*\[\s*(\d+)\s*\]/.exec(after);
    if (indexed && indexed[1] !== "1") continue; // argv[0] / argv[2]: not the entry
    // The wire's owner reads the entry exactly once, as a default parameter.
    if (indexed && isEntryOwner) continue;

    if (!indexed) {
      const whole = /^\s*(?=[,;)}\n]|$)/.test(after);
      if (whole) {
        // `const argv = process.argv` / a default parameter: the argument
        // vector. Its later [1] access is tracked below.
        const before = code.slice(0, i);
        const bound = /([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
        if (bound) aliases.add(bound[1]);
        else if (/[\]}]\s*=\s*$/.test(before)) {
          hits.push({
            line,
            message:
              "process.argv is destructured; use isEntry(import.meta.url, process.argv[1])",
          });
        }
        continue;
      }
      hits.push({
        line,
        message:
          "process.argv is destructured or called as a whole; use isEntry(import.meta.url, process.argv[1])",
      });
      continue;
    }

    const call = enclosingCall(code, i);
    if (!call) {
      hits.push({
        line,
        message:
          "process.argv[1] must be isEntry(import.meta.url, …)/runCli(args, …)'s second argument, never compared/basename/endsWith by hand",
      });
      continue;
    }
    const arg = argumentAt(code, call.open, i);
    // The entry vector is the SECOND input of both shapes: isEntry(url, argv1)
    // and runCli(argvArgs, argv1). Passing argv1 first is a semantic bug even
    // though the token is a whole argument.
    const positioned =
      call.name === "isEntry"
        ? arg.slot === 1 && arg.args[0].trim() === "import.meta.url"
        : arg.slot >= 1;
    if (
      !ENTRY_ALLOWED_CALLEES.has(call.name) ||
      arg.text.trim() !== `${ARGV_TOKEN}[1]` ||
      !positioned
    ) {
      hits.push({
        line,
        message:
          "process.argv[1] must be isEntry(import.meta.url, …)/runCli(args, …)'s second argument, never compared/basename/endsWith by hand",
      });
    }
  }

  for (const alias of aliases) {
    const escaped = alias.replace(/\$/g, "\\$");
    for (const match of code.matchAll(new RegExp(`\\b${escaped}\\b`, "g"))) {
      // `process.argv` contains the word `argv`; only a standalone alias counts.
      if (match.index > 0 && code[match.index - 1] === ".") continue;
      const after = code.slice(match.index + alias.length);
      if (/^\s*\[\s*1\s*\]/.test(after) || /^\s*[\]}]\s*=/.test(after)) {
        hits.push({
          line: lineAt(code, match.index),
          message: `${alias} aliases process.argv; read the entry through isEntry() instead`,
        });
      }
    }
  }

  hits.push(...checkRunCli(code));
  // One line can hold several process.argv[1] occurrences; report it once.
  return [...new Map(hits.map(hit => [`${hit.line}:${hit.message}`, hit])).values()];
};

/** Every script module under `<root>/script`. */
const collectScriptFiles = root =>
  collectSources(path.join(root, "script"), {
    suffixes: [".mjs"],
    skipDirs: SKIP_DIR,
    // A root without script/ is the floor's job below: it fails loud with a
    // count instead of a read error, and the floor is what protects the walk.
    missing: "empty",
  }).sort();

/**
 * Scan a tree for hand-rolled entry detection.
 * @param {string} [root]
 * @param {Map<string, string>} [allowlist] file -> reason
 * @returns {{ scanned: string[], violations: {file: string, line: number, message: string}[], stale: string[] }}
 */
const scanCliEntry = (
  root = repoRoot(import.meta.url),
  allowlist = ENTRY_ALLOWLIST,
) => {
  const files = collectScriptFiles(root);
  const scanned = files.map(f => path.relative(root, f).split(path.sep).join("/"));
  const raw = [];
  files.forEach((file, i) => {
    const isEntryOwner = scanned[i] === ENTRY_OWNER;
    for (const hit of checkSource(fs.readFileSync(file, "utf8"), { isEntryOwner })) {
      raw.push({ file: scanned[i], ...hit });
    }
  });
  const violations = raw.filter(v => !allowlist.has(v.file));
  const stale = [...allowlist.keys()].filter(
    rel => !scanned.includes(rel) || !raw.some(v => v.file === rel),
  );
  return { scanned, violations, stale };
};

/**
 * Scan a tree for the two exit-convention rules the shared wire implies.
 * @param {string} [root]
 * @returns {{ scanned: string[], violations: {file: string, line: number, message: string}[], users: number }}
 */
const scanExitConvergence = (root = repoRoot(import.meta.url)) => {
  const files = collectScriptFiles(root);
  const scanned = files.map(f => path.relative(root, f).split(path.sep).join("/"));
  const violations = [];
  let users = 0;
  files.forEach((file, i) => {
    const rel = scanned[i];
    const code = maskNonCode(fs.readFileSync(file, "utf8"));
    for (const hit of code.matchAll(EXIT_CALL_RE)) {
      violations.push({
        file: rel,
        line: lineAt(code, hit.index),
        message:
          "process.exit(...) ends the process where it stands; return the code and let runCli land it on process.exitCode",
      });
    }
    if (rel === ENTRY_OWNER) return;
    for (const hit of code.matchAll(RUN_CLI_DEF_RE)) {
      violations.push({
        file: rel,
        line: lineAt(code, hit.index),
        message: "a local runCli is a second wire; import it from script/args.mjs",
      });
    }
    if (/\brunCli\s*\(/.test(code)) users += 1;
  });
  return { scanned, violations, users };
};

/** CLI body.
 *  @param {string} [root]
 *  @param {Map<string, string>} [allowlist] injectable for the stale-entry test
 *  @returns {number} exit code */
const main = (root = repoRoot(import.meta.url), allowlist = ENTRY_ALLOWLIST) => {
  const { scanned, violations, stale } = scanCliEntry(root, allowlist);
  if (scanned.length < SCANNED_FILES_FLOOR) {
    console.error(
      `cli-entry: scanned only ${scanned.length} script file(s) under ${root}, floor is ${SCANNED_FILES_FLOOR} — the walk is broken`,
    );
    return 1;
  }
  const exits = scanExitConvergence(root);
  if (exits.users < RUN_CLI_USERS_FLOOR) {
    console.error(
      `cli-entry: only ${exits.users} script module(s) call the shared runCli, floor is ${RUN_CLI_USERS_FLOOR} — the wire is unused or the walk is broken`,
    );
    return 1;
  }
  for (const rel of stale) {
    console.error(
      `cli-entry: allowlist entry for ${rel} is stale (file gone or clean) — remove it`,
    );
  }
  const code = report("cli-entry", [...violations, ...exits.violations], {
    format: v => `${v.file}:${v.line}: ${v.message}`,
  });
  return stale.length > 0 || code === 1 ? 1 : 0;
};

if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main(resolveScanRoot(process.argv[2], import.meta.url));
}

export {
  ENTRY_ALLOWLIST,
  ENTRY_OWNER,
  RUN_CLI_USERS_FLOOR,
  SCANNED_FILES_FLOOR,
  checkSource,
  main,
  scanCliEntry,
  scanExitConvergence,
};
