// test/js/guard/hidden-filter-read-source — the hidden mask has one read facade.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const READ_FACADE = "core/layer/query/hidden.ts";
const INDEX_OWNER = "core/layer/runtime/leafHiddenState.ts";

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walk(JS_ROOT)) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const DIRECT_READ = /\bhiddenIndex\s*\.\s*(?:asSets|filterSetOf|has|size|hasBit)\s*\(/g;
const BANNED_VIEW = /\b(?:hiddenFilterSets|asSets)\s*\(/g;

const violations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    if (file === READ_FACADE || file === INDEX_OWNER) continue;
    for (const _ of src.matchAll(DIRECT_READ)) {
      found.push(`${file}: direct hiddenIndex read outside the query facade`);
    }
    for (const m of src.matchAll(BANNED_VIEW)) {
      found.push(`${file}: banned compatibility view ${m[0]}`);
    }
  }
  return found;
};

describe("hidden filter read source", () => {
  it("routes every Filter-bit read through the query facade", () => {
    const files = sources();
    expect(files[READ_FACADE]).toBeDefined();
    expect(files[READ_FACADE]).toContain("HIDDEN_BIT.Filter");
    expect(violations(files)).toEqual([]);
  });

  it("a direct hiddenIndex read outside the facade is RED", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner]}\nvoid (() => this.hiddenIndex.filterSetOf(\"probe\"));\n`,
    };
    expect(violations(broken)).toContain(
      `${owner}: direct hiddenIndex read outside the query facade`,
    );
  });

  it("a revived compatibility set view is RED", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner]}\nvoid (() => this.hiddenFilterSets());\n`,
    };
    expect(violations(broken)).toContain(
      `${owner}: banned compatibility view hiddenFilterSets(`,
    );
  });
});
