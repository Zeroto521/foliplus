// test/js/guard/crs-type-literal.test.ts — the CRS type vocabulary is single-sourced in CRS_TYPE.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// BD09 / GCJ02 / WGS84 are the CRS type vocabulary. CRS_TYPE in
// core/geo/coord.ts is the one source: the type is derived from it and every
// comparison reads a member. A bare quoted literal anywhere else in
// foliplus/js can drift from that source without a type error, so this guard
// fails on one. Comments are stripped first — prose names the three systems
// naturally and is not executable vocabulary.
const ROOT = resolve(".");
const SOURCE = resolve(ROOT, "foliplus/js");
const LITERAL = /["'](?:BD09|GCJ02|WGS84)["']/g;
const DEFINITION = /^\s*(?:BD09|GCJ02|WGS84):\s*["'](?:BD09|GCJ02|WGS84)["'],?\s*$/;
const COORD = "foliplus/js/core/geo/coord.ts";

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Strip comments while preserving line numbers so a hit names a real line. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

describe("CRS type vocabulary single source", () => {
  it("has no bare CRS literal outside the CRS_TYPE definition", () => {
    const hits: string[] = [];
    for (const file of walk(SOURCE, [])) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      const lines = codeOnly(readFileSync(file, "utf-8")).split("\n");
      for (const [i, line] of lines.entries()) {
        for (const m of line.matchAll(LITERAL)) {
          const isDefinition = rel === COORD && DEFINITION.test(line);
          if (!isDefinition) hits.push(`${rel}:${i + 1} ${m[0]}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
