// test/js/guard/layer-kind-vocabulary — the layer-kind vocabulary has one name.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
// The tile/vector/canvas/solid/cluster/custom facts live in LAYER_KIND; a bare
// unqualified name could silently bind to another kind
// domain (ORDER_KIND, ROW_KIND, FILTER_KIND, ...). Other *_KIND vocabularies are
// separate domains and deliberately untouched by this guard.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const VOCAB = "foliplus/js/core/layer/const.ts";
const DERIVED = "foliplus/js/core/layer/model/layer.ts";
const EXPECTED = ["tile", "vector", "canvas", "solid", "cluster", "custom"];

// Assembled from quoted fragments so the guard never spells its own token.
const TOKEN = "K" + "IND";
const BARE = new RegExp(`(?<![A-Za-z0-9_])${TOKEN}(?![A-Za-z0-9_])`);
const QUOTED = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g;

const tsFiles = (): string[] =>
  globSync({
    cwd: ROOT,
    patterns: ["foliplus/js/**/*.ts", "test/js/**/*.ts"],
    absolute: false,
  }).sort();

const bareHits = (file: string, src: string): string[] =>
  src.split("\n").flatMap((line, i) => {
    const code = line.replace(QUOTED, "");
    return BARE.test(code) ? [`${file}:${i + 1}: bare ${TOKEN}`] : [];
  });

const valuesOf = (src: string): string[] => {
  const block = src.match(/const LAYER_KIND = \{([\s\S]*?)\} as const/)?.[1] ?? "";
  return [...block.matchAll(/"([a-z]+)"/g)].map(m => m[1]);
};

describe("layer kind vocabulary", () => {
  it("declares exactly tile/vector/canvas/solid/cluster/custom in LAYER_KIND", () => {
    expect(valuesOf(readFileSync(resolve(ROOT, VOCAB), "utf8"))).toEqual(EXPECTED);
  });

  it("derives LayerKind from the one table", () => {
    const src = readFileSync(resolve(ROOT, DERIVED), "utf8");
    expect(src).toContain(
      "type LayerKind = (typeof LAYER_KIND)[keyof typeof LAYER_KIND];",
    );
  });

  it("has no bare KIND token outside quoted UI text", () => {
    const hits = tsFiles().flatMap(file =>
      bareHits(file, readFileSync(resolve(ROOT, file), "utf8")),
    );
    expect(hits, `use LAYER_KIND.* instead of ${TOKEN}`).toEqual([]);
  });

  it("teeth: an injected bare token and a drifted value are both caught", () => {
    const consumer = "foliplus/js/core/layer/runtime/layerFactory.ts";
    const src = readFileSync(resolve(ROOT, consumer), "utf8");
    const injected = src.replace("kind: LAYER_KIND.VECTOR", `kind: ${TOKEN}.VECTOR`);
    expect(injected).not.toBe(src);
    expect(bareHits(consumer, injected)).not.toEqual([]);
    const vocab = readFileSync(resolve(ROOT, VOCAB), "utf8");
    expect(valuesOf(vocab.replace('TILE: "tile"', 'TILE: "raster"'))).not.toEqual(
      EXPECTED,
    );
  });
});
