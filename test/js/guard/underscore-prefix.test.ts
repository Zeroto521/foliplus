// Own-code leading underscores are reserved for Leaflet's private API names.
// These four identifiers were renamed to semantic names; this guard keeps the
// old spellings from creeping back into production JS.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");
const FORBIDDEN = ["_index", "_cleanup", "_TABLES", "_COMPONENT_TABLES"];

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : name.endsWith(".ts") ? [p] : [];
  });

describe("own-code underscore prefixes", () => {
  it("does not reintroduce the renamed own-code identifiers", () => {
    const hits: string[] = [];
    for (const file of walk(JS)) {
      const src = readFileSync(file, "utf8");
      for (const name of FORBIDDEN) {
        if (new RegExp(`\\b${name}\\b`).test(src)) {
          hits.push(`${relative(ROOT, file).replace(/\\/g, "/")} :: ${name}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
