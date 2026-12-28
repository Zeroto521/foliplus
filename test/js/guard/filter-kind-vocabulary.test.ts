// test/js/guard/filter-kind-vocabulary — filter AST/dimension kinds are one vocabulary.
//
// The filter model owns enum/range/atom in FILTER_KIND and the group kinds
// and/or in FILTER_GROUP. Producers and readers in foliplus/js must use the
// named constants: a raw kind literal is a drift risk because the persisted
// value is a plain string. The scan covers both the `kind:`/comparison read
// sites and `case` labels. Other kind domains (value kind, filter field kind,
// dispatch kind) are separate vocabularies.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const VOCAB = "foliplus/js/core/layer/model/filterAst.ts";

/** Exact file|source-line exemptions: only the vocabulary declaration. */
const ALLOWED_RAW_KINDS: Record<string, string> = {
  [`${VOCAB}|ENUM: "enum",`]: "the one enum value declaration",
  [`${VOCAB}|RANGE: "range",`]: "the one range value declaration",
  [`${VOCAB}|ATOM: "atom",`]: "the one atom value declaration",
  [`${VOCAB}|AND: "and",`]: "the one and value declaration",
  [`${VOCAB}|OR: "or",`]: "the one or value declaration",
};

const productionFiles = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"], absolute: false }).sort();

const staleAllowlist = (entries: Record<string, string>): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    return !readFileSync(resolve(ROOT, file), "utf8")
      .split("\n")
      .some(actual => actual.trim() === line);
  });

const violationsOf = (
  file: string,
  src: string,
  overrides: Record<string, string> = {},
): string[] => {
  const hits: string[] = [];
  for (const [i, line] of src.split("\n").entries()) {
    const m = line.match(
      /\b(kind|filterValue)\s*(?::|===|!==|=)\s*(["'])(enum|range|atom|and|or)\2|\bcase\s+(["'])(enum|range|atom|and|or)\4/,
    );
    if (!m) continue;
    const key = `${file}|${line.trim()}`;
    if (ALLOWED_RAW_KINDS[key] !== undefined || overrides[key] !== undefined) continue;
    hits.push(`${file}:${i + 1}: raw ${m[3] ?? m[5]} filter kind`);
  }
  return hits;
};

describe("filter kind vocabulary", () => {
  it("declares exactly enum/range/atom in FILTER_KIND", () => {
    const src = readFileSync(resolve(ROOT, VOCAB), "utf8");
    const block = src.match(/const FILTER_KIND = \{([\s\S]*?)\} as const/)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z]+)"/g)].map(m => m[1])).toEqual([
      "enum",
      "range",
      "atom",
    ]);
  });

  it("declares exactly and/or in FILTER_GROUP", () => {
    const src = readFileSync(resolve(ROOT, VOCAB), "utf8");
    const block = src.match(/const FILTER_GROUP = \{([\s\S]*?)\} as const/)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z]+)"/g)].map(m => m[1])).toEqual(["and", "or"]);
  });

  it("uses no raw filter kind literal in production modules", () => {
    const hits = productionFiles().flatMap(file =>
      violationsOf(file, readFileSync(resolve(ROOT, file), "utf8")),
    );
    expect(hits, "use FILTER_KIND.* instead of a raw kind literal").toEqual([]);
  });

  it("detects an injected raw kind in a consumer", () => {
    // A surviving consumer, not the vocabulary file: the raw literal must be
    // caught at a read site after the controller's dimensions moved to core.
    const file = "foliplus/js/control/LayerControl/ui/overlayPanel/filterBody.ts";
    const src = readFileSync(resolve(ROOT, file), "utf8");
    const injected = src.replace(/kind:\s*FILTER_KIND\.[A-Z]+/, 'kind: "enum"');
    expect(injected).not.toBe(src);
    expect(violationsOf(file, injected)).not.toEqual([]);
    // The body's data-filter-value mirror is the same vocabulary: a raw
    // value there must be caught as well.
    const injectedValue = src.replace(
      /filterValue = FILTER_KIND\.[A-Z]+/,
      'filterValue = "range"',
    );
    expect(injectedValue).not.toBe(src);
    expect(violationsOf(file, injectedValue)).not.toEqual([]);
  });

  it("detects an injected raw group kind in a consumer", () => {
    // The parser compares the persisted group kind at a read site; a raw
    // "and" there must be caught by the same vocabulary scan.
    const file = "foliplus/js/core/layer/model/filterParse.ts";
    const src = readFileSync(resolve(ROOT, file), "utf8");
    const injected = src.replace("FILTER_GROUP.AND", '"and"');
    expect(injected).not.toBe(src);
    expect(violationsOf(file, injected)).not.toEqual([]);
  });

  it("detects an injected raw case literal in a consumer", () => {
    // The evaluator reads the persisted kinds via `case`; a raw case literal
    // must be caught too, or a `case "and"` / `case "enum"` drifts silently.
    const file = "foliplus/js/core/layer/resolve/filterEval.ts";
    const src = readFileSync(resolve(ROOT, file), "utf8");
    const injected = src
      .replace("case FILTER_GROUP.AND:", 'case "and":')
      .replace("case FILTER_KIND.ENUM:", 'case "enum":');
    expect(injected).not.toBe(src);
    expect(violationsOf(file, injected)).not.toEqual([]);
  });

  it("does not flag a kind-word-prefixed case label", () => {
    // The closing quote must be anchored: a label that merely *starts* with a
    // kind word (e.g. "atomBomb") is not the persisted kind and must not be
    // flagged. The control below proves the scan still catches a real kind.
    for (const word of ["atomBomb", "andromeda", "rangeX", "oracle"]) {
      expect(violationsOf("probe.ts", `case "${word}":`)).toEqual([]);
    }
    expect(violationsOf("probe.ts", 'case "atom":')).not.toEqual([]);
  });

  it("anchors the exact allowlist and proves stale entries fail", () => {
    expect(staleAllowlist(ALLOWED_RAW_KINDS)).toEqual([]);
    expect(staleAllowlist({ [`${VOCAB}|retired line`]: "stale" })).toHaveLength(1);
  });
});
