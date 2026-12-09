// test/js/guard/persisted-state-ownership -- every persisted storage suffix has
// an owner and a state classification. storage-key-vocabulary keeps the suffix
// set closed; this guard answers WHAT each key may hold (UI preference,
// component-private state, user content), so a new key cannot land without an
// ownership decision and a row cannot outlive its key.
import { walkProductionTs } from "./shared/source-scan.js";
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
    owner: "core/layer/model/layerDoc.ts",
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
    owner: "control/SearchControl/logic/history.ts",
    kind: "COMPONENT_PRIVATE",
    reason: "the search control keeps its own query history",
  },
  measure: {
    owner: "control/MeasureControl/store.ts",
    kind: "USER_CONTENT",
    reason: "measured distances are user-authored content, not UI-local state",
  },
};

/** suffix -> foliplus/js-relative file that declares it. */
const suffixDeclarations = (root: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(root)) {
    const rel = relative(root, file).split("\\").join("/");
    const code = codeOnly(readFileSync(file, "utf8"));
    const re = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) out.set(match[1], rel);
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

/** Rows whose owner file is not on disk. */
const missingOwners = (
  table: Record<string, { owner: string; kind: StateClass; reason: string }>,
  exists: (rel: string) => boolean,
): string[] =>
  Object.entries(table)
    .filter(([, row]) => !exists(row.owner))
    .map(([suffix, row]) => `${suffix}: owner ${row.owner} missing`);

describe("persisted state ownership", () => {
  const declared = suffixDeclarations(JS_ROOT);
  const files = new Set([...declared.values()].map(rel => rel));

  it("scans the real tree and finds the five suffixes", () => {
    expect(declared.size).toBeGreaterThanOrEqual(5);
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
});
