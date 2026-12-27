#!/usr/bin/env node
// script/check/underscore-prefix-scan — guard against old own-code underscore spellings.
// It walks one root's foliplus/js tree, reporting old spellings of identifiers
// that were renamed to semantic names. Comments, string/template text and
// regex bodies are blanked first by the shared lexical masker, so a mention in
// prose is not a hit. The CLI exits 1 when any hit remains.
import { isEntry } from "../args.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { maskNonCode } from "./lexical-mask.mjs";
import { report } from "./report.mjs";
import { collectSources } from "./source-scan.mjs";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const FORBIDDEN = ["_index", "_cleanup", "_TABLES", "_COMPONENT_TABLES"];

/** Reuses the one shared walker instead of a second hand-rolled traversal. */
const walk = dir => collectSources(dir, { suffixes: [".ts"] });

/** Scan one root containing foliplus/js; defaults to this repo. */
const scan = (root = repoRoot(import.meta.url)) => {
  const base = resolve(root);
  const js = join(base, "foliplus", "js");
  const hits = [];
  for (const file of walk(js)) {
    // Only identifiers count. The shared masker blanks comments, strings,
    // templates and regex bodies with the same length and line numbers, so a
    // prose mention of an old spelling no longer false-flags while a real
    // code identifier is still matched.
    const code = maskNonCode(readFileSync(file, "utf8"));
    for (const name of FORBIDDEN) {
      if (new RegExp(`\\b${name}\\b`).test(code)) {
        hits.push(`${relative(base, file).replace(/\\/g, "/")} :: ${name}`);
      }
    }
  }
  return hits;
};

/** CLI verdict: 1 when a renamed identifier returned, else 0. */
const main = (root = repoRoot(import.meta.url)) => {
  const hits = scan(root);
  return report("underscore-prefix-scan", hits);
};

export { main, scan };
if (isEntry(import.meta.url, process.argv[1])) {
  // Optional positional root, like the other guards: the default is this
  // repo, never the caller's cwd.
  process.exitCode = main(process.argv[2]);
}
