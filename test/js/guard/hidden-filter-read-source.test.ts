import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/hidden-filter-read-source — the hidden mask has one read facade and the visibility verdict one assembly point.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const READ_FACADE = "core/layer/query/hidden.ts";
const INDEX_OWNER = "core/layer/runtime/leafHiddenState.ts";

/** Each skipped file is an exemption from the scan above, not a permanent
 *  pass: an owner that is renamed, deleted or stops carrying the exempted read
 *  must fail here instead of silently widening the guard. */
const EXEMPTIONS: ReadonlyArray<{ file: string; anchor: RegExp }> = [
  { file: READ_FACADE, anchor: /HIDDEN_BIT\.Filter/ },
  { file: INDEX_OWNER, anchor: /createLeafHiddenIndex/ },
];
const staleExemptions = (files: Record<string, string>): string[] =>
  EXEMPTIONS.filter(({ file, anchor }) => !anchor.test(files[file] ?? "")).map(
    ({ file }) => file,
  );

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const DIRECT_READ = /\bhiddenIndex\s*\.\s*(?:asSets|filterSetOf|has|size|hasBit)\s*\(/g;
const BANNED_VIEW = /\b(?:hiddenFilterSets|asSets)\s*\(/g;
/** The one module allowed to assemble the six-factor visibility verdict. */
const VISIBILITY_OWNER = "control/LayerControl/domain/visibility.ts";
const VERDICT_ASSEMBLY = /\bresolveVisibility\s*\(/g;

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

/** A second visibility chain would assemble the verdict somewhere else (or
 *  twice); the shared resolve primitive is the single source of that AND. */
const visibilityViolations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    if (!file.startsWith("control/LayerControl/")) continue;
    const calls = [...src.matchAll(VERDICT_ASSEMBLY)].length;
    if (calls === 0) continue;
    if (file !== VISIBILITY_OWNER) {
      found.push(`${file}: visibility verdict assembled outside ${VISIBILITY_OWNER}`);
    } else if (calls > 1) {
      found.push(`${file}: second visibility chain (${calls} resolveVisibility calls)`);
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

  it("assembles the visibility verdict in exactly one place", () => {
    const files = sources();
    expect(files[VISIBILITY_OWNER]).toBeDefined();
    expect([...files[VISIBILITY_OWNER].matchAll(VERDICT_ASSEMBLY)].length).toBe(1);
    expect(visibilityViolations(files)).toEqual([]);
  });

  it("a second visibility chain is RED", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner]}\nvoid (() => resolveVisibility({} as never));\n`,
    };
    expect(visibilityViolations(broken)).toContain(
      `${owner}: visibility verdict assembled outside ${VISIBILITY_OWNER}`,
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

  it("keeps every scan exemption live, not stale", () => {
    expect(staleExemptions(sources())).toEqual([]);
    // Teeth: without the owners the check reports them instead of passing.
    expect(staleExemptions({})).toEqual([READ_FACADE, INDEX_OWNER]);
  });
});
