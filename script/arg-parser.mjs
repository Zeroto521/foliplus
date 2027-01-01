#!/usr/bin/env node
// script/arg-parser — one argv parser for every script, so flags and help cannot drift between entries
/**
 * Zero-dependency CLI argument parser for foliplus build scripts.
 *
 * Pure function design — parseArgs never exits or prints. The caller
 * decides how to handle help/errors (return an exit code; `runCli` below
 * wires it to process.exitCode). This makes it testable in isolation.
 *
 * Usage:
 *   import { parseArgs, usageText } from "./arg-parser.mjs";
 *
 *   const spec = {
 *     dev:       { type: "bool"   },
 *     check:     { type: "bool"   },
 *     root:      { type: "string", default: ".", desc: "Project root directory" },
 *     threshold: { type: "number", default: 10 },
 *   };
 *
 *   const result = parseArgs(process.argv.slice(2), spec);
 *   if (result.help) { console.log(usageText(spec)); return 0; }
 *   if (result.errors.length) { console.error(usageText(spec)); return 1; }
 *
 * Supports:
 *   --flag            (boolean)
 *   --flag=value      (string)
 *   --flag value      (string, positional after flag)
 *   -d                (short flag, single-char)
 *   --help / -h       (set help=true, no error)
 *
 * Types: "bool", "string" (default), "number", "array". A non-numeric value
 * for a "number" flag is an error, not a silent coercion failure.
 */
import { pathToFileURL } from "node:url";

/**
 * Parse argv into a result object. Never exits — caller handles help/errors.
 *
 * @param {string[]} argv — process.argv.slice(2)
 * @param {object} spec — flag spec (see above)
 * @returns {{ help: boolean, errors: string[], [flagName]: any }}
 */
const parseArgs = (argv, spec) => {
  const result = {};
  for (const [name, meta] of Object.entries(spec)) {
    if (meta.type === "array") result[name] = [];
    else result[name] = meta.default ?? false;
  }
  result.help = false;
  result.errors = [];

  let i = 0;
  while (i < argv.length) {
    const token = argv[i];

    // -h is always --help (checked before short-flag lookup)
    if (token === "-h") {
      result.help = true;
      return result;
    }

    // Short flags: -d -> --dev (resolved via spec)
    if (token.startsWith("-") && !token.startsWith("--") && token.length === 2) {
      const short = token.slice(1);
      // Look up which flag uses this short
      let resolved = null;
      for (const [name, meta] of Object.entries(spec)) {
        if (meta.short === short) {
          resolved = name;
          break;
        }
      }
      if (resolved) {
        result[resolved] = true;
        i++;
      } else {
        result.errors.push(`Unknown short flag: ${token}`);
        i++;
      }
      continue;
    }

    if (token === "--help") {
      result.help = true;
      return result;
    }

    if (!token.startsWith("--")) {
      result.errors.push(`Unknown argument: ${token}`);
      i++;
      continue;
    }

    const eqIdx = token.indexOf("=");
    const flag = token.slice(2, eqIdx === -1 ? undefined : eqIdx);
    const value = eqIdx === -1 ? null : token.slice(eqIdx + 1);

    if (!spec[flag]) {
      result.errors.push(`Unknown flag: --${flag}`);
      i++;
      continue;
    }

    const meta = spec[flag];

    if (meta.type === "bool") {
      if (value !== null) {
        result.errors.push(`--${flag} is a boolean flag, does not take a value`);
        i++;
      } else {
        result[flag] = true;
        i++;
      }
    } else if (meta.type === "array") {
      // --flag=a --flag=b --flag c
      if (value !== null) {
        result[flag].push(value);
        i++;
      } else {
        if (i + 1 >= argv.length) {
          result.errors.push(`--${flag} requires a value`);
          i++;
        } else {
          result[flag].push(argv[i + 1]);
          i += 2;
        }
      }
    } else {
      let raw = null;
      if (value !== null) {
        raw = value;
        i++;
      } else {
        if (i + 1 >= argv.length) {
          result.errors.push(`--${flag} requires a value`);
          i++;
        } else {
          raw = argv[i + 1];
          i += 2;
        }
      }
      // `type: "number"` is declared as a real type here (and advertised as `n`
      // in help), so it must coerce — otherwise the default is silently
      // replaced by a string, and `pct > threshold` compares against NaN.
      if (meta.type === "number") {
        if (raw !== null && raw.trim() !== "") {
          const n = Number(raw);
          if (Number.isFinite(n)) result[flag] = n;
          else result.errors.push(`--${flag} must be a number: ${raw}`);
        } else if (raw !== null) {
          // `Number("")` is 0, which would masquerade as an explicit zero.
          result.errors.push(`--${flag} requires a value`);
        }
      } else if (raw !== null) {
        result[flag] = raw;
      }
    }
  }

  return result;
};

/**
 * Print a usage string with descriptions.
 */
const usageText = spec => {
  const lines = ["Usage:"];
  for (const [name, meta] of Object.entries(spec)) {
    const typeHint =
      meta.type === "string" ? "path" : meta.type === "number" ? "n" : "value";
    let prefix = "  ";
    if (meta.short) prefix += `-${meta.short}, `;
    prefix += `--${name}`;
    if (meta.type === "array") prefix += " [repeated]";
    else if (meta.type !== "bool") prefix += ` <${typeHint}>`;
    if (meta.desc) prefix += `  # ${meta.desc}`;
    lines.push(prefix);
  }
  return lines.join("\n");
};

/**
 * Whether this module is the process's CLI entry.
 *
 * The one primitive every `script/**` executable uses instead of comparing
 * `process.argv[1]` by hand. Both sides are compared as file URLs, so a path
 * carrying spaces, `#`, `?`, backslashes or non-ASCII characters survives:
 * a hand-built `file://${path}` URL does not, and `basename`/`endsWith`
 * comparisons accept a same-named copy in another directory.
 *
 * `argv1` is `undefined` under `node -e` / the REPL, where there is no entry
 * file. Relative paths resolve against `process.cwd()`. Symlinks are not
 * resolved: a script reached through a symlink compares as a different path.
 *
 * @param {string} importMetaUrl the caller's own `import.meta.url`
 * @param {string | null | undefined} argv1 node's `process.argv[1]`
 * @returns {boolean}
 */
const isEntry = (importMetaUrl, argv1) => {
  if (argv1 === undefined || argv1 === null || argv1 === "") return false;
  return importMetaUrl === pathToFileURL(argv1).href;
};
/**
 * The one CLI entry wire: run `main` only when this file is the entry module,
 * and land its result on `process.exitCode`.
 *
 * Every `script/**` executable ends with `runCli(main, import.meta.url)`
 * instead of comparing `process.argv[1]` by hand or growing a local wrapper;
 * `script/check/cli-entry.mjs` fails on either shape. Two entry shapes exist:
 * ordinary scripts pass their `main(argv)` directly, `emit-*` generators pass
 * a `runMain(argv)` pre-function — `runCli` only calls whatever it is handed.
 * `main(argv)` may return
 * a number or a Promise of one; the `undefined` a write-only path returns
 * counts as 0. A rejected promise or a synchronous throw is reported on stderr
 * and becomes exit code 1 — the shape `build.mjs` used to hand-roll. When this
 * module is not the entry, nothing runs and `process.exitCode` is untouched,
 * so a test can import a script without side effects.
 *
 * The settled code is written to `process.exitCode`, overwriting whatever it
 * held: one process reports one verdict, and the call returns the code it
 * settled on so a test can assert it without reading process state.
 *
 * `argv` and `entry` are injectable so a test drives the entry decision
 * in-process: a spawned child process is invisible to the coverage collector.
 *
 * @param {(argv: string[]) => number | Promise<number> | undefined} main
 * @param {string} selfUrl the caller's own `import.meta.url`
 * @param {string[]} [argv] defaults to `process.argv.slice(2)`
 * @param {string | null} [entry] defaults to `process.argv[1]`
 * @returns {number | Promise<number> | undefined} the settled exit code, or
 *   `undefined` when this module is not the entry
 */
const runCli = (
  main,
  selfUrl,
  argv = process.argv.slice(2),
  entry = process.argv[1],
) => {
  if (!isEntry(selfUrl, entry)) return undefined;
  const settle = code => {
    process.exitCode = code;
    return code;
  };
  try {
    const result = main(argv);
    if (result && typeof result.then === "function") {
      return result.then(settle, err => {
        console.error(err);
        return settle(1);
      });
    }
    return settle(result ?? 0);
  } catch (err) {
    console.error(err);
    return settle(1);
  }
};

export { isEntry, parseArgs, runCli, usageText };
