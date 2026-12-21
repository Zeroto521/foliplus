#!/usr/bin/env node
// script/check/filter-source-key — filter source keys come from FILTER_SOURCE, never a drifting literal
/**
 * Guard: FILTER_SOURCE key drift over the MeasureControl surface.
 *
 * A surface's source name in the shared filterStore is a persistence key:
 * the value is stored in the record and must never be spelled at a call site
 * in a way that can drift from the constant. The well-known names live in
 * FILTER_SOURCE (core/layer/runtime/filterStore.ts); a control with a fixed single
 * surface (MeasureControl's type filter) references the constant, and a typo
 * at a call site would silently create a second record entry or read an empty
 * slot.
 *
 * Scope: MeasureControl (production + test) — the only control with a fixed
 * single filter surface. HeatmapControl keys by a dynamic selected-layer id,
 * so it has no fixed literal to pin. A control whose source name is a layer id
 * in an event payload (LayerControl's mock `id: "measure"`) is NOT a
 * filterStore source key and is outside this scope.
 *
 * Usage: `node script/check/filter-source-key.mjs [root]`
 *   Prints each violation as `file:line: text` and exits 1 when any are found.
 */
import { SKIP_DIR } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VALUE = "measure";
const SOURCE_EXT = new Set([".ts", ".tsx"]);
/** Walk a directory and return source files (`.ts` / `.tsx`), skipping build dirs. */
const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (SOURCE_EXT.has(path.extname(ent.name))) out.push(p);
  }
  return out;
};

/**
 * A storage-key suffix is not a filterStore source name. `scopedStorageKey(map,
 * "measure")` spells the measure record's own key suffix, not a filterStore
 * source name — the two only share the word. Strip the balanced call so the
 * scanner cannot confuse the two.
 */
const SCOPED_KEY_CALL = /scopedStorageKey\s*\(/g;

/** Blank a balanced call, preserving newlines so reported line numbers stay true.
 *  A line-bounded regex snapped when the call was formatted across lines: the
 *  exemption silently disappeared and the guard false-flagged a storage key.
 */
const blankBalancedCall = (src, opener) => {
  let out = src;
  for (const match of src.matchAll(opener)) {
    const start = match.index;
    let i = start + match[0].length;
    let depth = 1;
    for (; i < src.length && depth > 0; i += 1) {
      if (src[i] === "(") depth += 1;
      else if (src[i] === ")") depth -= 1;
    }
    if (depth !== 0) continue;
    out =
      out.slice(0, start) + src.slice(start, i).replace(/[^\r\n]/g, " ") + out.slice(i);
  }
  return out;
};

/**
 * The storage-key suffix is single-sourced in a module-level declaration:
 * `const STORAGE_SUFFIX = "measure" as const;` (also `export const`, an
 * explicit `: string` annotation, and a trailing `satisfies` clause), or in
 * the `storageSuffix` field of the component's identity record. Both are
 * storage keys (the same record, the same word) — not a filterStore source
 * name — so strip them too. A bare `"measure"` literal OUTSIDE those forms (a
 * scoped key call or a suffix declaration) is a filter-source-key drift and
 * must still be flagged.
 */
const STORAGE_SUFFIX_DECL =
  /const\s+STORAGE_SUFFIX(?:\s*:\s*[^=;]+)?\s*=\s*"[^"]*"\s*(?:as\s+const|satisfies\s+[^;]+)?\s*;/g;
const IDENTITY_SUFFIX_FIELD = /\bstorageSuffix\s*:\s*"[^"]*"/g;
/**
 * The identity helper takes a component stem, not a filterStore source key:
 * `identityOf("measure")` derives the namespace, the artifact prefix and the
 * storage suffix from the stem. Strip that helper call's argument; a bare
 * `"measure"` anywhere else is still a filter-source-key drift.
 */
const IDENTITY_STEM_ARG = /\bidentityOf\s*\(\s*"[^"]*"\s*\)/g;

/**
 * Find bare `"measure"` string literals in the MeasureControl source tree.
 * @param root repo root; MeasureControl is scanned under `<root>/foliplus/js`
 *   and `<root>/test/js`.
 * @returns [{file, line, text}] — `file` is repo-relative, `line` is 1-based.
 */
const findBareFilterSourceKeys = (root = process.cwd()) => {
  const targets = [
    ...walk(path.join(root, "foliplus", "js", "control", "MeasureControl")),
    ...walk(path.join(root, "test", "js", "control", "MeasureControl")),
  ];
  const needle = `"${VALUE}"`;
  const hits = [];
  for (const file of targets) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const src = fs.readFileSync(file, "utf8");
    const stripped = blankBalancedCall(src, SCOPED_KEY_CALL)
      .replace(STORAGE_SUFFIX_DECL, match => match.replace(/[^\r\n]/g, " "))
      .replace(IDENTITY_SUFFIX_FIELD, match => match.replace(/[^\r\n]/g, " "))
      .replace(IDENTITY_STEM_ARG, match => match.replace(/[^\r\n]/g, " "));
    const lines = src.split(/\r?\n/);
    stripped.split(/\r?\n/).forEach((line, i) => {
      if (line.includes(needle)) {
        hits.push({
          file: rel,
          line: i + 1,
          text: lines[i].trim(),
        });
      }
    });
  }
  return hits;
};

/** CLI entry — only when executed directly, never when a test imports this. */
const main = (root = process.cwd()) => {
  const hits = findBareFilterSourceKeys(root);
  for (const h of hits) {
    console.log(
      `${h.file}:${h.line}: bare "${VALUE}" literal — use FILTER_SOURCE.MEASURE`,
    );
  }
  return hits.length === 0 ? 0 : 1;
};

const runCli = (argv, entry) => {
  if (entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(argv[0]);
  }
};
runCli(process.argv.slice(2), process.argv[1]);

export { findBareFilterSourceKeys, main, runCli, walk };
