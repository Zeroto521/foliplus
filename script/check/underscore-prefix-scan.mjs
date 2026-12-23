// script/check/underscore-prefix-scan — guard against old own-code underscore spellings.
// It walks one root's foliplus/js tree, reporting old spellings of identifiers
// that were renamed to semantic names. The CLI exits 1 when any hit remains.
import { isEntry } from "../args.mjs";
import { collectSources } from "./source-scan.mjs";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const FORBIDDEN = ["_index", "_cleanup", "_TABLES", "_COMPONENT_TABLES"];

/** Reuses the one shared walker instead of a second hand-rolled traversal. */
const walk = dir => collectSources(dir, { suffixes: [".ts"] });

/** Scan one root containing foliplus/js; defaults to process.cwd(). */
const scan = (root = process.cwd()) => {
  const base = resolve(root);
  const js = join(base, "foliplus", "js");
  const hits = [];
  for (const file of walk(js)) {
    const source = readFileSync(file, "utf8");
    for (const name of FORBIDDEN) {
      if (new RegExp(`\\b${name}\\b`).test(source)) {
        hits.push(`${relative(base, file).replace(/\\/g, "/")} :: ${name}`);
      }
    }
  }
  return hits;
};

/** CLI verdict: 1 when a renamed identifier returned, else 0. */
const main = (root = process.cwd()) => {
  const hits = scan(root);
  for (const hit of hits) console.log(hit);
  console.log(`underscore-prefix hits=${hits.length}`);
  return hits.length ? 1 : 0;
};

export { main, scan };
if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main();
}
