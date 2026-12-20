// test/js/guard/filter-op-vocabulary — filter atom ops are one vocabulary.
//
// The filter model owns between/eq/ne/in in FILTER_OP; the union type and the
// persisted-record validator both derive from that table. An op value is
// compared and persisted across a runtime boundary, so a raw literal anywhere
// else is a drift risk (a renamed op would silently drop stored filters).
//
// RAW_OP is deliberately context-free: it matches an op-looking word inside any
// quoted string, including comments and unrelated data. That is stricter than
// today's production tree needs (no legitimate occurrence exists outside
// FILTER_OP) and is a deliberate trade: a false positive is visible and cheap
// to allowlist with a reason, while a narrower pattern risks missing a real op
// spelling. Narrow it only when a legitimate non-op string appears.
import { staleLineAllowlist } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const VOCAB = "foliplus/js/core/layer/model/filterAst.ts";
/** The evaluator: its op switches derive from the vocabulary, not from the
 *  owner. */
const EVALUATOR = "foliplus/js/core/layer/resolve/filterEval.ts";
/** The persisted-record schema gate owns the one runtime op set. */
const PERSISTED_PARSER = "foliplus/js/core/layer/model/persistedFilter.ts";

/** Exact file|source-line exemptions: only the four value declarations. */
const ALLOWED_RAW_OPS: Record<string, string> = {
  [`${VOCAB}|BETWEEN: "between",`]: "the one between value declaration",
  [`${VOCAB}|EQ: "eq",`]: "the one eq value declaration",
  [`${VOCAB}|NE: "ne",`]: "the one ne value declaration",
  [`${VOCAB}|IN: "in",`]: "the one in value declaration",
};

const RAW_OP = /(["'])(between|eq|ne|in)\1/g;

const productionFiles = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"], absolute: false }).sort();

const readSource = (file: string): string => readFileSync(resolve(ROOT, file), "utf8");

const violationsOf = (file: string, src: string): string[] => {
  const hits: string[] = [];
  for (const [i, line] of src.split("\n").entries()) {
    const raw = [...line.matchAll(RAW_OP)].map(m => m[2]);
    if (raw.length === 0) continue;
    const key = `${file}|${line.trim()}`;
    if (ALLOWED_RAW_OPS[key] !== undefined) continue;
    hits.push(`${file}:${i + 1}: raw filter op literal (${raw.join(", ")})`);
  }
  return hits;
};

describe("filter op vocabulary", () => {
  it("declares exactly between/eq/ne/in in FILTER_OP", () => {
    const src = readFileSync(resolve(ROOT, VOCAB), "utf8");
    const block = src.match(/const FILTER_OP = \{([\s\S]*?)\} as const/)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z]+)"/g)].map(m => m[1])).toEqual([
      "between",
      "eq",
      "ne",
      "in",
    ]);
  });

  it("derives the union type and the runtime set from FILTER_OP", () => {
    const vocabSrc = readFileSync(resolve(ROOT, VOCAB), "utf8");
    expect(vocabSrc).toContain(
      "type FilterOp = (typeof FILTER_OP)[keyof typeof FILTER_OP];",
    );
    const parserSrc = readFileSync(resolve(ROOT, PERSISTED_PARSER), "utf8");
    expect(parserSrc).toContain("new Set<string>(Object.values(FILTER_OP));");
  });

  it("uses no raw filter op literal in production modules", () => {
    const files = productionFiles();
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap(file =>
      violationsOf(file, readFileSync(resolve(ROOT, file), "utf8")),
    );
    expect(hits, "use FILTER_OP.* instead of a raw op literal").toEqual([]);
  });

  it("scans a non-empty vocabulary surface", () => {
    const matches = productionFiles().flatMap(file => [
      ...readFileSync(resolve(ROOT, file), "utf8").matchAll(RAW_OP),
    ]);
    expect(matches).toHaveLength(Object.keys(ALLOWED_RAW_OPS).length);
  });

  it("detects an injected raw op in a producer and a case label", () => {
    const producer = "foliplus/js/control/LayerControl/ui/overlayPanel/filterBody.ts";
    const producerSrc = readFileSync(resolve(ROOT, producer), "utf8");
    const injectedProducer = producerSrc.replace(
      /op: FILTER_OP\.BETWEEN/,
      'op: "between"',
    );
    expect(injectedProducer).not.toBe(producerSrc);
    expect(violationsOf(producer, injectedProducer)).not.toEqual([]);

    const evalSrc = readFileSync(resolve(ROOT, EVALUATOR), "utf8");
    const injectedSwitch = evalSrc.replace(/case FILTER_OP\.BETWEEN/, 'case "between"');
    expect(injectedSwitch).not.toBe(evalSrc);
    expect(violationsOf(EVALUATOR, injectedSwitch)).not.toEqual([]);
  });

  it("anchors the exact allowlist and proves stale entries fail", () => {
    expect(staleLineAllowlist(ALLOWED_RAW_OPS, readSource)).toEqual([]);
    expect(
      staleLineAllowlist({ [`${VOCAB}|retired line`]: "stale" }, readSource),
    ).toHaveLength(1);
  });
});
