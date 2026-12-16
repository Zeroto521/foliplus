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
  isLeafKind,
  isLeafNode,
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

  // ── kind predicate single source ─────────────────────────────────────────
  // The kind faces are isBranchKind / isLeafKind / isFolderKind
  // (model/kind.ts, derived from ORDER_KIND_DESCRIPTOR): a caller that
  // compares a kind to any ORDER_KIND member re-derives the descriptor answer
  // by hand. The audit's K1 batch unified the leaf comparisons; this scan now
  // covers every member, so a folder compare cannot hide behind a leaf-only
  // scan.
  //
  // file -> how many comparisons are still there and why. A row must still hit
  // and keep its exact count, so fixing one site without updating the row is RED
  // and adding a new site is RED.

  /** One comparison against any order kind, in either operand order. */
  const KIND_COMPARE = /[!=]==\s*ORDER_KIND\.\w+|ORDER_KIND\.\w+\s*[!=]==/g;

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

  const kindPredicateHits = (sources: Map<string, string>): Map<string, number> => {
    const out = new Map<string, number>();
    for (const [file, src] of sources) {
      const count = [...codeOnly(src).matchAll(KIND_COMPARE)].length;
      if (count > 0) out.set(file, count);
    }
    return out;
  };

  const KIND_PREDICATE_ALLOWED: Record<string, { count: number; reason: string }> = {
    // K1: every leaf/branch question in the projection and command layer now
    // asks the descriptor faces (isLeafKind / isLeafNode / isBranchKind). These rows are the
    // legal closed-set discriminants that remain, one row per file with the
    // exact count; converting a site must update this table.
    "foliplus/js/control/LayerControl/ui/listPanel/list.ts": {
      count: 1,
      reason:
        "the folder arm narrows the ProjectedEntry union to read members; the leaf arm asks isLeafNode",
    },
    "foliplus/js/core/layer/model/kind.ts": {
      count: 1,
      reason:
        "the descriptor module itself: groupBodyOf dispatches on the parsed key kind",
    },
    "foliplus/js/core/layer/model/doc.ts": {
      count: 1,
      reason:
        "folderRoleOf dispatches on a key prefix (kindOfKey), not a live node kind",
    },
  };

  const kindPredicateProblems = (
    hits: Map<string, number>,
    allowed: Record<string, { count: number; reason: string }>,
  ): string[] => {
    const out: string[] = [];
    for (const [file, count] of hits) {
      const row = allowed[file];
      if (!row) {
        out.push(
          `${file}: ${count} handwritten kind predicate(s) - use the descriptor faces`,
        );
      } else if (row.count !== count) {
        out.push(`${file}: expected ${row.count} kind predicate(s), found ${count}`);
      }
    }
    return out;
  };

  const staleKindRows = (
    hits: Map<string, number>,
    allowed: Record<string, { count: number; reason: string }>,
  ): string[] => Object.keys(allowed).filter(file => !hits.has(file));

  const sources = productionSources();
  const hits = kindPredicateHits(sources);

  it("scans the whole production tree for kind predicates", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(hits.size).toBeGreaterThan(0);
  });

  it("asks the descriptor faces instead of comparing to an order kind", () => {
    expect(kindPredicateProblems(hits, KIND_PREDICATE_ALLOWED)).toEqual([]);
  });

  it("keeps no stale kind-predicate allowlist row", () => {
    expect(staleKindRows(hits, KIND_PREDICATE_ALLOWED)).toEqual([]);
    for (const row of Object.values(KIND_PREDICATE_ALLOWED)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("classifies through the descriptor table, default and injected", () => {
    // The default table: the one leaf kind is a leaf, the branch kinds are not.
    expect(isLeafKind(ORDER_KIND.LAYER)).toBe(true);
    expect(isLeafKind(ORDER_KIND.FOLDER)).toBe(false);
    expect(isLeafKind(ORDER_KIND.GROUP)).toBe(false);
    // The object-level form answers from the same table.
    expect(isLeafNode({ kind: ORDER_KIND.LAYER })).toBe(true);
    expect(isLeafNode({ kind: ORDER_KIND.FOLDER })).toBe(false);
    // An injected table: the face follows the table, not the kind's name.
    const injected = {
      ...ORDER_KIND_DESCRIPTOR,
      [ORDER_KIND.LAYER]: {
        ...ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER],
        canContain: [ORDER_KIND.LAYER],
      },
      [ORDER_KIND.FOLDER]: {
        ...ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER],
        canContain: [],
      },
    } as typeof ORDER_KIND_DESCRIPTOR;
    expect(isLeafKind(ORDER_KIND.LAYER, injected)).toBe(false);
    expect(isLeafKind(ORDER_KIND.FOLDER, injected)).toBe(true);
    expect(isLeafNode({ kind: ORDER_KIND.LAYER }, injected)).toBe(false);
    expect(isLeafNode({ kind: ORDER_KIND.FOLDER }, injected)).toBe(true);
  });

  it("narrows a kind-discriminated node to its leaf arm (type level)", () => {
    // A boolean face cannot carry the answer into the parent object; the
    // un-suppressed member reads below fail typecheck if isLeafNode ever
    // degenerates to boolean (the @ts-expect-error lines then stay unused for
    // the opposite arm, which is itself a typecheck error).
    type ProbeEntry =
      | { readonly kind: typeof ORDER_KIND.LAYER; readonly layer: { id: string } }
      | {
          readonly kind: typeof ORDER_KIND.FOLDER;
          readonly members: readonly string[];
        };
    const read = (entry: ProbeEntry): string => {
      if (isLeafNode(entry)) {
        // @ts-expect-error a leaf arm has no members
        expect(entry.members).toBeUndefined();
        return entry.layer.id;
      }
      expect(entry.members.length).toBeGreaterThan(0);
      // @ts-expect-error a branch arm has no layer
      expect(entry.layer).toBeUndefined();
      return entry.members.join();
    };
    expect(read({ kind: ORDER_KIND.LAYER, layer: { id: "a" } })).toBe("a");
    expect(read({ kind: ORDER_KIND.FOLDER, members: ["b"] })).toBe("b");
  });

  it("turns RED when a kind has no descriptor face (type level)", () => {
    // The descriptor table is total over ORDER_KIND: dropping a row is a type
    // error, so a new kind cannot ship without its faces.
    const partial: Partial<typeof ORDER_KIND_DESCRIPTOR> = {
      [ORDER_KIND.LAYER]: ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER],
    };
    // Type-level only: this RED is enforced by typecheck, not at runtime.
    // @ts-expect-error a kind without a descriptor row does not satisfy the total table
    const _total: typeof ORDER_KIND_DESCRIPTOR = partial;
    expect(Object.keys(ORDER_KIND_DESCRIPTOR).sort()).toEqual(
      Object.values(ORDER_KIND).sort(),
    );
  });

  it("turns RED on an injected handwritten predicate and a count drift", () => {
    const injected = new Map(sources);
    injected.set(
      "foliplus/js/core/layer/command/fake.ts",
      "if (node.kind === ORDER_KIND.LAYER) return doc;",
    );
    expect(
      kindPredicateProblems(kindPredicateHits(injected), KIND_PREDICATE_ALLOWED),
    ).not.toEqual([]);
    // The scan covers every member: a folder compare is RED too.
    const folderInjected = new Map(sources);
    folderInjected.set(
      "foliplus/js/core/layer/command/fake.ts",
      "if (node.kind === ORDER_KIND.FOLDER) return doc;",
    );
    expect(
      kindPredicateProblems(kindPredicateHits(folderInjected), KIND_PREDICATE_ALLOWED),
    ).not.toEqual([]);
    const grown = new Map(sources);
    const [first] = [...hits.keys()];
    grown.set(
      first,
      `${readFileSync(resolve(ROOT, first), "utf8")}\nif (node.kind !== ORDER_KIND.LAYER) return;\n`,
    );
    expect(
      kindPredicateProblems(kindPredicateHits(grown), KIND_PREDICATE_ALLOWED),
    ).not.toEqual([]);
    expect(staleKindRows(new Map(), KIND_PREDICATE_ALLOWED)).toEqual(
      Object.keys(KIND_PREDICATE_ALLOWED),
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

  it("derives the runtime kind from capability probes only", () => {
    // The runtime carrier kind (tile/vector/canvas/...) is a capability fact;
    // the order document kind is a different vocabulary. Reading the doc table
    // here would make one kind answer twice.
    const src = readFileSync(
      resolve(ROOT, "foliplus/js/core/layer/runtime/capabilityQuery.ts"),
      "utf8",
    );
    const docKindReads = (text: string): string[] =>
      /ORDER_KIND|model\/kind/.test(codeOnly(text))
        ? ["runtime kind derivation reads the order kind table"]
        : [];
    expect(docKindReads(src)).toEqual([]);
    expect(docKindReads(`${src}\nconst probe = ORDER_KIND.LAYER;`)).not.toEqual([]);
  });
});
