#!/usr/bin/env node
// script/build/emit-whitespace — render the JS whitespace table from the Python package's JSON source, so one table feeds both stacks
/**
 * Generate `foliplus/js/platform/whitespaceTable.ts` from
 * `foliplus/_whitespace.json`.
 *
 * The whitespace union is a cross-stack fact: Python reads the JSON at import
 * (foliplus/_whitespace.py) and JS gets this generated module. Keeping the
 * table in one file means a code point cannot be added on one side only; a
 * hand-edited generated file is caught by
 * test/js/guard/whitespace-table.test.ts, which re-renders this module and
 * compares the committed content after normalizing line endings.
 *
 * Usage:
 *   node script/build/emit-whitespace.mjs           # write the generated file
 *   node script/build/emit-whitespace.mjs --check   # fail if it is stale
 */
import { usageText, isEntry, parseArgs } from "../arg-parser.mjs";
import { repoRoot } from "./build-path.mjs";
import { readTextOrNull } from "./read-input.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = "foliplus/_whitespace.json";
const TARGET = "foliplus/js/platform/whitespaceTable.ts";

const SPEC = {
  check: {
    type: "bool",
    desc: "Don't write; fail when the committed table is stale",
  },
};

/** Validate the machine-readable table: integers, code points, sorted, unique. */
const parseCodepoints = source => {
  const raw = JSON.parse(source);
  if (!Array.isArray(raw)) {
    throw new TypeError(`whitespace table must be a JSON array, got ${typeof raw}`);
  }
  const codepoints = raw.map(value => {
    if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) {
      throw new TypeError(
        `whitespace table entry ${JSON.stringify(value)} is not a code point`,
      );
    }
    return value;
  });
  if (codepoints.length === 0) throw new Error("whitespace table is empty");
  const canonical = [...new Set(codepoints)].sort((a, b) => a - b);
  if (JSON.stringify(codepoints) !== JSON.stringify(canonical)) {
    throw new Error("whitespace table must be sorted and duplicate-free");
  }
  return codepoints;
};

/** Render the generated module. Pure: the guard re-renders and compares. */
const renderWhitespaceTable = codepoints => {
  const lines = [];
  let line = "  ";
  for (const codepoint of codepoints) {
    const entry = `0x${codepoint.toString(16)},`;
    if (line.length > 2 && line.length + 1 + entry.length > 88) {
      lines.push(line);
      line = "  ";
    }
    line += (line === "  " ? "" : " ") + entry;
  }
  lines.push(line);
  return [
    "// platform/whitespaceTable — GENERATED from foliplus/_whitespace.json; do not edit.",
    "// Regenerate with: node script/build/emit-whitespace.mjs",
    "//",
    "// The code points are the union of the Python and JS host whitespace sets;",
    "// foliplus/_whitespace.py reads the same JSON for the Python side.",
    "",
    "const SHARED_WHITESPACE_CODEPOINTS: readonly number[] = [",
    ...lines,
    "];",
    "",
    "export { SHARED_WHITESPACE_CODEPOINTS };",
    "",
  ].join("\n");
};

/** The process-facing surface of the CLI. Every field is injectable so the
 *  entry point is exercised in-process: a spawned CLI is invisible to the
 *  coverage gate that judges this file. */
const defaultEnv = () => ({
  argv: process.argv.slice(2),
  root: repoRoot(import.meta.url),
  read: path => readFileSync(path, "utf8"),
  write: (path, content) => writeFileSync(path, content),
  log: message => console.log(message),
  error: message => console.error(message),
});

/** Run the CLI against an injectable environment; returns the exit code.
 *  Overrides merge over the process defaults, so a test names only what it
 *  replaces and the default wiring is still exercised. */
const main = (overrides = {}) => {
  const env = { ...defaultEnv(), ...overrides };
  const raw = parseArgs(env.argv, SPEC);
  if (raw.help) {
    env.log(usageText(SPEC));
    return 0;
  }
  if (raw.errors.length) {
    env.error(raw.errors.join("\n"));
    return 1;
  }
  const sourceText = readTextOrNull(resolve(env.root, SOURCE), env.read);
  if (sourceText === null) {
    env.error(`${SOURCE} is missing or unreadable under ${env.root}`);
    return 1;
  }
  // Every rejection parseCodepoints raises — malformed JSON, a non-array, a
  // non-code-point entry, an unsorted table — is a bad input, not a crash:
  // report it on one line with the reason instead of a JSON.parse/TypeError
  // stack escaping the CLI.
  let codepoints;
  try {
    codepoints = parseCodepoints(sourceText.replace(/\r\n/g, "\n"));
  } catch (err) {
    env.error(`${SOURCE} is not a valid whitespace table: ${err.message}`);
    return 1;
  }
  const rendered = renderWhitespaceTable(codepoints);
  const target = resolve(env.root, TARGET);
  if (raw.check) {
    const committed = readTextOrNull(target, env.read);
    if (committed === null) {
      env.error(
        `${TARGET} is missing or unreadable - run: node script/build/emit-whitespace.mjs`,
      );
      return 1;
    }
    if (committed.replace(/\r\n/g, "\n") !== rendered) {
      env.error(`${TARGET} is stale - run: node script/build/emit-whitespace.mjs`);
      return 1;
    }
    env.log(`${TARGET} is up to date`);
    return 0;
  }
  env.write(target, rendered);
  env.log(`wrote ${TARGET} (${codepoints.length} code points)`);
  return 0;
};

// The one line a unit test cannot reach in-process (the CLI only runs itself
// in a child process); its behavior is covered end to end by the spawn test.
if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main();
}

export { main, parseCodepoints, renderWhitespaceTable };
