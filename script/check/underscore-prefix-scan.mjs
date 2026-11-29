// script/check/underscore-prefix-scan — guard against old own-code underscore spellings.
// The canonical scan used by test/js/guard/underscore-prefix.test.ts; running
// it directly reports the same hits and exits 1 when an old spelling returns.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");
const FORBIDDEN = ["_index", "_cleanup", "_TABLES", "_COMPONENT_TABLES"];

const walk = dir =>
  readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : name.endsWith(".ts") ? [p] : [];
  });

const scan = () => {
  const hits = [];
  for (const file of walk(JS)) {
    const source = readFileSync(file, "utf8");
    for (const name of FORBIDDEN) {
      if (new RegExp(`\\b${name}\\b`).test(source)) {
        hits.push(`${relative(ROOT, file).replace(/\\/g, "/")} :: ${name}`);
      }
    }
  }
  return hits;
};

const main = () => {
  const hits = scan();
  for (const hit of hits) console.log(hit);
  console.log(`underscore-prefix hits=${hits.length}`);
  return hits.length ? 1 : 0;
};

export { scan };
if (process.argv[1] && process.argv[1].endsWith("underscore-prefix-scan.mjs")) {
  process.exitCode = main();
}
