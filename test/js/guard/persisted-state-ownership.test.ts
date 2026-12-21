// test/js/guard/persisted-state-ownership -- every persisted storage suffix has
// an owner and a state classification. storage-key-vocabulary keeps the suffix
// set closed; this guard answers WHAT each key may hold (UI preference,
// component-private state, user content), so a new key cannot land without an
// ownership decision and a row cannot outlive its key.
import { identityOf } from "#core/lifecycle/index.js";
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus/js");
const MIN_REASON_LENGTH = 20;

type StateClass = "UI_PREF" | "COMPONENT_PRIVATE" | "USER_CONTENT" | "MIXED";

/** One row per persisted storage suffix: who owns the state and what it is.
 *  The UI-local persistence audit's four criteria decide whether UI-local
 *  aggregate layer_doc record; the other keys are component-private or
 *  user content and are explicitly classified here instead of silently
 *  sharing the vocabulary. */
const OWNERSHIP: Record<string, { owner: string; kind: StateClass; reason: string }> = {
  layer_doc: {
    owner: "core/layer/model/layerDoc/record.ts",
    kind: "MIXED",
    reason:
      "order/intent are domain state; the ui domain is the UI-local preference record",
  },
  heatmap: {
    owner: "control/HeatmapControl/manager/persistence.ts",
    kind: "COMPONENT_PRIVATE",
    reason:
      "Heatmap panel selection and style cache; label/border preferences are pending a move to layer_doc.intent",
  },
  export_rect: {
    owner: "control/ExportControl/persistence.ts",
    kind: "COMPONENT_PRIVATE",
    reason: "the export preview rectangle is the component's own viewport",
  },
  search: {
    owner: "control/SearchControl/record.ts",
    kind: "COMPONENT_PRIVATE",
    reason: "the search control keeps its own query history",
  },
  measure: {
    owner: "control/MeasureControl/record.ts",
    kind: "USER_CONTENT",
    reason: "measured distances are user-authored content, not UI-local state",
  },
};

/** suffix -> foliplus/js-relative file that declares it. */
const suffixDeclarations = (sources: Map<string, string>): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [rel, src] of sources) {
    const code = codeOnly(src);
    // Sanctioned spellings: the module-local constant, and the stem of a
    // control's identity record when that module reads its derived suffix.
    for (const m of code.matchAll(/const STORAGE_SUFFIX\s*=\s*(["'])([^"']+)\1/g)) {
      out.set(m[2], rel);
    }
    if (!/IDENTITY\.storageSuffix/.test(code)) continue;
    for (const m of code.matchAll(/identityOf\("([^"]+)"\)/g)) {
      out.set(identityOf(m[1]).storageSuffix, rel);
    }
  }
  return out;
};

/** STORAGE_SUFFIX assignments the literal scan above cannot read: a dynamic
 *  value would silently escape the ownership table. */
const unreadableDeclarations = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [rel, src] of sources) {
    const code = stripComments(src);
    const assignments = [...code.matchAll(/STORAGE_SUFFIX\s*=\s*/g)].length;
    const literals = [...code.matchAll(/const STORAGE_SUFFIX\s*=\s*(["'])([^"']+)\1/g)]
      .length;
    const identityAliases = [
      ...code.matchAll(/STORAGE_SUFFIX\s*=\s*(?:\w+\.)?storageSuffix\b/g),
    ].length;
    if (assignments > literals + identityAliases) {
      out.push(
        `${rel}: ${assignments - literals - identityAliases} STORAGE_SUFFIX assignment(s) are not string literals`,
      );
    }
  }
  return out;
};

/** Declared suffixes with no ownership row (a new key landed unclassified). */
const unclassified = (
  declared: Map<string, string>,
  table: Record<string, { owner: string; kind: StateClass; reason: string }>,
): string[] =>
  [...declared.keys()]
    .filter(suffix => table[suffix] === undefined)
    .map(suffix => `${suffix}: no ownership row`);

/** Ownership rows whose suffix no longer exists (a stale classification). */
const staleRows = (
  declared: Map<string, string>,
  table: Record<string, { owner: string; kind: StateClass; reason: string }>,
): string[] =>
  Object.keys(table)
    .filter(suffix => !declared.has(suffix))
    .map(suffix => `${suffix}: stale ownership row`);

/** Rows whose owner file is not the file that declares the suffix. */
const componentRoot = (rel: string): string => {
  const parts = rel.split("/");
  // A file directly under a root dir (core/x.ts) has no second segment: the
  // component is the root, never the file name.
  return parts.length > 2
    ? parts.slice(0, 2).join("/")
    : parts.slice(0, -1).join("/") || ".";
};

/** Rows whose owner lives outside the subtree that declares the suffix: a
 *  row may name a consumer, but it must stay in the same component. */
const misplacedOwners = (
  declared: Map<string, string>,
  table: Record<string, { owner: string; kind: StateClass; reason: string }>,
): string[] =>
  Object.entries(table).flatMap(([suffix, row]) => {
    const decl = declared.get(suffix);
    if (decl === undefined) return [];
    return componentRoot(decl) === componentRoot(row.owner)
      ? []
      : [`${suffix}: owner ${row.owner} is outside ${componentRoot(decl)}`];
  });

/** Rows whose owner file is not on disk. */
const missingOwners = (
  table: Record<string, { owner: string; kind: StateClass; reason: string }>,
  exists: (rel: string) => boolean,
): string[] =>
  Object.entries(table)
    .filter(([, row]) => !exists(row.owner))
    .map(([suffix, row]) => `${suffix}: owner ${row.owner} missing`);

describe("persisted state ownership", () => {
  const sources = new Map(
    [...walkProductionTs(JS_ROOT)].map(file => [
      relative(JS_ROOT, file).split("\\").join("/"),
      readFileSync(file, "utf8"),
    ]),
  );
  const declared = suffixDeclarations(sources);
  const files = new Set([...declared.values()].map(rel => rel));

  it("reads a root-level file's component as its root dir", () => {
    expect(componentRoot("core/foo.ts")).toBe("core");
    expect(componentRoot("core/layer/foo.ts")).toBe("core/layer");
    expect(componentRoot("platform/input.ts")).toBe("platform");
  });

  it("scans the real tree and finds the five suffixes", () => {
    expect(declared.size).toBeGreaterThanOrEqual(5);
    expect(unreadableDeclarations(sources)).toEqual([]);
    expect([...declared.keys()].sort()).toEqual([
      "export_rect",
      "heatmap",
      "layer_doc",
      "measure",
      "search",
    ]);
  });

  it("classifies every declared suffix", () => {
    expect(unclassified(declared, OWNERSHIP)).toEqual([]);
  });

  it("keeps no stale ownership row", () => {
    expect(staleRows(declared, OWNERSHIP)).toEqual([]);
  });

  it("points every row at an owner file that exists", () => {
    const exists = (rel: string): boolean => {
      try {
        readFileSync(join(JS_ROOT, rel));
        return true;
      } catch {
        return false;
      }
    };
    expect(missingOwners(OWNERSHIP, exists)).toEqual([]);
    expect(misplacedOwners(declared, OWNERSHIP)).toEqual([]);
    for (const row of Object.values(OWNERSHIP)) {
      expect(row.reason.length).toBeGreaterThanOrEqual(MIN_REASON_LENGTH);
    }
    expect(files.size).toBeGreaterThanOrEqual(5);
  });

  it("turns RED on a new unclassified suffix", () => {
    const injected = new Map(declared);
    injected.set("cursor_row", "control/LayerControl/const.ts");
    expect(unclassified(injected, OWNERSHIP)).toEqual(["cursor_row: no ownership row"]);
  });

  it("turns RED on a stale ownership row", () => {
    const injected = new Map(declared);
    injected.delete("heatmap");
    expect(staleRows(injected, OWNERSHIP)).toContain("heatmap: stale ownership row");
  });

  it("turns RED on a dynamic suffix declaration", () => {
    const injected = new Map([
      ["control/X/const.ts", "const STORAGE_SUFFIX = `cursor_row`;"],
    ]);
    expect(unreadableDeclarations(injected)).toEqual([
      "control/X/const.ts: 1 STORAGE_SUFFIX assignment(s) are not string literals",
    ]);
  });

  it("turns RED on an owner outside the declaring subtree", () => {
    const injected = new Map([["layer_doc", "core/layer/model/layerDoc/record.ts"]]);
    const table = {
      layer_doc: {
        owner: "control/LayerControl/ui/surface.ts",
        kind: "MIXED" as const,
        reason: "the injected row points at another component",
      },
    };
    expect(misplacedOwners(injected, table)).toEqual([
      "layer_doc: owner control/LayerControl/ui/surface.ts is outside core/layer",
    ]);
  });
});
