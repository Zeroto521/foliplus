// test/js/guard/layer-kind-vocabulary — the layer-kind vocabulary has one name.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
// The tile/vector/canvas/solid/cluster/custom facts live in LAYER_KIND; a bare
// unqualified name could silently bind to another kind
// domain (ORDER_KIND, ROW_KIND, FILTER_KIND, ...). Other *_KIND vocabularies are
// separate domains and deliberately untouched by this guard.
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  ORDER_KIND_DESCRIPTOR,
  branchDocKeyOf,
  isFolderKind,
} from "#core/layer/index.js";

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

  // ── leaf predicate single source ─────────────────────────────────────────
  // The one leaf/branch face is isBranchKind (model/kind.ts isBranchKind): a
  // caller that compares a kind to ORDER_KIND.LAYER re-derives the descriptor
  // answer by hand. The audit's K1 batch unifies them; this scan keeps the
  // remaining debt exact (count per file) instead of trusting a comment.
  //
  // file -> how many comparisons are still there and why. A row must still hit
  // and keep its exact count, so fixing one site without updating the row is RED
  // and adding a new site is RED.

  /** One comparison against the leaf kind, in either operand order. */
  const LEAF_COMPARE = /[!=]==\s*ORDER_KIND\.LAYER|ORDER_KIND\.LAYER\s*[!=]==/g;

  const productionSources = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const file of globSync({
      cwd: ROOT,
      patterns: ["foliplus/js/**/*.ts"],
      absolute: false,
    }).sort()) {
      out.set(file, readFileSync(resolve(ROOT, file), "utf8"));
    }
    return out;
  };

  const leafPredicateHits = (sources: Map<string, string>): Map<string, number> => {
    const out = new Map<string, number>();
    for (const [file, src] of sources) {
      const count = [...codeOnly(src).matchAll(LEAF_COMPARE)].length;
      if (count > 0) out.set(file, count);
    }
    return out;
  };

  const LEAF_PREDICATE_ALLOWED: Record<string, { count: number; reason: string }> = {
    // K1 remainder: leaf/branch questions that still compare to the leaf kind
    // in the projection or command layer. Each row is one site; converting it
    // must update this table (the count is exact).
    "foliplus/js/core/layer/resolve/view.ts": {
      count: 2,
      reason:
        "view adapter splits leaf rows from branch entries; K1 remainder outside this batch",
    },
    "foliplus/js/core/layer/resolve/aggregate.ts": {
      count: 2,
      reason:
        "role table separates layer rows from branch members; K1 remainder outside this batch",
    },
    "foliplus/js/core/layer/command/present.ts": {
      count: 1,
      reason:
        "leaf role comes from the registry; the branch arm has its own stored role",
    },
    "foliplus/js/core/layer/model/doc.ts": {
      count: 1,
      reason: "sanitize reparents an over-depth leaf while a branch keeps its children",
    },
    "foliplus/js/control/HeatmapControl/scan/extract.ts": {
      count: 1,
      reason: "heatmap scan skips branch rows before reading a layer id",
    },
    "foliplus/js/control/LayerControl/domain/orderCommand.ts": {
      count: 3,
      reason:
        "panel-domain role and step reads: the branch arm has its own role source",
    },
    "foliplus/js/control/LayerControl/domain/presence/retire.ts": {
      count: 1,
      reason:
        "presence retirement: the leaf check decides whether the tombstone marker is persisted",
    },
    // K2b: the panel's layer/branch and folder/group branches now ask the
    // descriptor faces (isLeafKind / isFolderKind / branchDocKeyOf); the rows
    // for these four files were removed with the hand-written predicates.
    "foliplus/js/control/LayerControl/ui/listPanel/cursor.ts": {
      count: 1,
      reason: "row-identity dispatch: the cursor's ref union is branch-aware (K2/K3)",
    },
    "foliplus/js/control/LayerControl/ui/listPanel/list.ts": {
      count: 2,
      reason: "row construction: the entry kind selects the row shape (K2/K3)",
    },
    "foliplus/js/control/LayerControl/ui/listPanel/rowFrame.ts": {
      count: 1,
      reason: "late-entry framing: the kind selects the framed row (K3)",
    },
    "foliplus/js/core/layer/model/childKey.ts": {
      count: 1,
      reason: "key parsing dispatches on the key's kind; not a node leaf/branch face",
    },
  };

  const leafPredicateProblems = (
    hits: Map<string, number>,
    allowed: Record<string, { count: number; reason: string }>,
  ): string[] => {
    const out: string[] = [];
    for (const [file, count] of hits) {
      const row = allowed[file];
      if (!row) {
        out.push(`${file}: ${count} handwritten leaf predicate(s) - use isBranchKind`);
      } else if (row.count !== count) {
        out.push(`${file}: expected ${row.count} leaf predicate(s), found ${count}`);
      }
    }
    return out;
  };

  const staleLeafRows = (
    hits: Map<string, number>,
    allowed: Record<string, { count: number; reason: string }>,
  ): string[] => Object.keys(allowed).filter(file => !hits.has(file));

  const sources = productionSources();
  const hits = leafPredicateHits(sources);

  it("scans the whole production tree for leaf predicates", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(hits.size).toBeGreaterThan(0);
  });

  it("asks the descriptor face instead of comparing to the leaf kind", () => {
    expect(leafPredicateProblems(hits, LEAF_PREDICATE_ALLOWED)).toEqual([]);
  });

  it("keeps no stale leaf-predicate allowlist row", () => {
    expect(staleLeafRows(hits, LEAF_PREDICATE_ALLOWED)).toEqual([]);
    for (const row of Object.values(LEAF_PREDICATE_ALLOWED)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("turns RED on an injected handwritten predicate and a count drift", () => {
    const injected = new Map(sources);
    injected.set(
      "foliplus/js/core/layer/command/fake.ts",
      "if (node.kind === ORDER_KIND.LAYER) return doc;",
    );
    expect(
      leafPredicateProblems(leafPredicateHits(injected), LEAF_PREDICATE_ALLOWED),
    ).not.toEqual([]);
    const grown = new Map(sources);
    const [first] = [...hits.keys()];
    grown.set(
      first,
      `${readFileSync(resolve(ROOT, first), "utf8")}\nif (node.kind !== ORDER_KIND.LAYER) return;\n`,
    );
    expect(
      leafPredicateProblems(leafPredicateHits(grown), LEAF_PREDICATE_ALLOWED),
    ).not.toEqual([]);
    expect(staleLeafRows(new Map(), LEAF_PREDICATE_ALLOWED)).toEqual(
      Object.keys(LEAF_PREDICATE_ALLOWED),
    );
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

  it("derives the panel's kind faces from the descriptor table", () => {
    // A fourth kind proves the faces answer from descriptor data, not from a
    // second hand-written kind list: the probe is injected into a copy.
    const probe = {
      ...ORDER_KIND_DESCRIPTOR,
      PROBE: {
        ...ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER],
        prefix: "probe:",
        canContain: [],
      },
    } as typeof ORDER_KIND_DESCRIPTOR;
    expect(isFolderKind("PROBE" as never, probe)).toBe(false);
    expect(branchDocKeyOf("PROBE" as never, "overlay", "x", probe)).toBe(
      "probe:overlay:x",
    );
    expect(isFolderKind(ORDER_KIND.FOLDER)).toBe(true);
    expect(isFolderKind(ORDER_KIND.GROUP)).toBe(false);
    expect(branchDocKeyOf(ORDER_KIND.FOLDER, "overlay", "f")).toBe("folder:overlay:f");
    expect(branchDocKeyOf(ORDER_KIND.GROUP, "base", "g")).toBe("group:base:g");
  });
});
