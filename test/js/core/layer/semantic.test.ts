// Unit tests for core/layer/semantic - the pure identity/visibility query layer.
// The six-factor gather stays in the controller; these tests supply factors
// directly so the query layer is exercised without DOM, map or UI.
import { describe, expect, it } from "vitest";
import type { LayerInfo, LayerRole, VisibilityFactors } from "#core/layer/index.js";
import {
  type LayerIdentity,
  type LayerVisibilityReasonCode,
  type LayerVisibilityRecord,
  type LayerVisibilitySet,
  type SemanticQuery,
  type SemanticSources,
  createSemanticQuery,
  emptySemanticQuery,
} from "#core/layer/semantic.js";

const TRUE_FACTORS: VisibilityFactors = {
  declared: true,
  container: true,
  zoom: true,
  opacity: true,
  filter: true,
  ancestor: true,
};

const row = (
  id: string,
  name: string,
  authorName: string,
  role: LayerRole,
  layer: unknown = {},
): LayerInfo => ({ id, name, authorName, role, layer, kind: "vector" }) as LayerInfo;

const sources = (
  rows: readonly LayerInfo[],
  byId: Record<string, Partial<VisibilityFactors>> = {},
): SemanticSources => ({
  rows,
  factorsOf: current => ({ ...TRUE_FACTORS, ...byId[current.id] }),
});

describe("core/layer/semantic", () => {
  describe("resolveByName", () => {
    it("resolves id first, then current name, then author name", () => {
      const roads = row("roads", "Main Road", "Roads", "overlay");
      const other = row("other", "roads", "Other", "base");
      const query = createSemanticQuery(sources([roads, other]));

      const identity: LayerIdentity | null = query.resolveByName("roads");
      expect(identity?.id).toBe("roads");
      expect(query.resolveByName("Main Road")?.id).toBe("roads");
      expect(query.resolveByName("Other")?.id).toBe("other");
    });

    it("keeps resolving the author name after a rename, not a middle name", () => {
      const layer = row("layer-1", "Final Name", "Original", "overlay");
      const query = createSemanticQuery(sources([layer]));

      expect(query.resolveByName("Original")?.id).toBe("layer-1");
      expect(query.resolveByName("Final Name")?.renamedFrom).toBe("Original");
      expect(query.resolveByName("Middle Name")).toBeNull();
    });

    it("reports cross-role duplicates as ambiguous unless role narrows", () => {
      const overlay = row("a", "roads", "roads-a", "overlay");
      const base = row("b", "roads", "roads-b", "base");
      const query = createSemanticQuery(sources([overlay, base]));

      expect(query.resolveByName("roads")).toBeNull();
      expect(query.resolveByName("roads", { role: "base" })?.id).toBe("b");
      expect(query.resolveByName("roads", { role: "overlay" })?.id).toBe("a");
      expect(query.resolveByName("roads", { role: "base" })?.role).toBe("base");
    });

    it("missing names and case/whitespace variants do not match", () => {
      const layer = row("a", "Roads", "Roads", "overlay");
      const query = createSemanticQuery(sources([layer]));

      expect(query.resolveByName("nope")).toBeNull();
      expect(query.resolveByName("roads")).toBeNull();
      expect(query.resolveByName(" Roads ")).toBeNull();
    });
  });

  describe("visibilityOf", () => {
    it("omitted names scans all rows; an empty array is an empty answer", () => {
      const a = row("a", "A", "A", "overlay");
      const b = row("b", "B", "B", "base");
      const query = createSemanticQuery(sources([a, b]));

      const all: LayerVisibilitySet = query.visibilityOf();
      expect(all.visible.map(r => r.id)).toEqual(["a", "b"]);
      expect(all.hidden).toEqual([]);
      expect(all.missing).toEqual([]);
      expect(all.ambiguous).toEqual([]);
      expect(query.visibilityOf([])).toEqual({
        visible: [],
        hidden: [],
        missing: [],
        ambiguous: [],
        unavailable: [],
      });
    });

    it("buckets hidden rows with a stable reason code and no factors leak", () => {
      const a = row("a", "A", "A", "overlay");
      const b = row("b", "B", "B", "overlay");
      const query = createSemanticQuery(sources([a, b], { b: { zoom: false } }));

      const answer = query.visibilityOf(["a", "b"]);
      expect(answer.visible.map(r => r.id)).toEqual(["a"]);
      expect(answer.hidden).toHaveLength(1);
      const hidden: LayerVisibilityRecord = answer.hidden[0];
      const code: LayerVisibilityReasonCode | null = hidden.reasonCode;
      expect(code).toBe("zoom");
      expect(hidden.id).toBe("b");
      expect(hidden.visible).toBe(false);
      expect(hidden.reasonCode).toBe("zoom");
      expect(hidden.reason).toEqual(expect.any(String));
      expect(hidden.reason?.length).toBeGreaterThan(0);
      expect(hidden.onMap).toBe(true);
      expect(hidden.unresolved).toBe(false);
      expect(hidden).not.toHaveProperty("factors");
      expect(answer.visible[0].reasonCode).toBeNull();
      expect(answer.visible[0].reason).toBeNull();
    });

    it("a registry row without a layer is hidden only when the gather says so", () => {
      const pending = row("pending", "Pending", "Pending", "overlay", null);
      const query = createSemanticQuery(
        sources([pending], { pending: { container: false } }),
      );

      const answer = query.visibilityOf(["pending"]);
      expect(answer.hidden).toHaveLength(1);
      expect(answer.hidden[0]).toMatchObject({
        reasonCode: "container",
        onMap: false,
        unresolved: true,
      });
    });

    it("a late-bound row on the map follows the single six-factor gather", () => {
      const late = row("late", "Late", "Late", "overlay", null);
      const query = createSemanticQuery(sources([late]));

      const answer = query.visibilityOf(["late"]);
      expect(answer.visible).toHaveLength(1);
      expect(answer.visible[0]).toMatchObject({
        id: "late",
        visible: true,
        onMap: true,
        unresolved: true,
        reasonCode: null,
      });
    });

    it("a null factor gather is reported as unavailable, not hidden", () => {
      const a = row("a", "A", "A", "overlay");
      const query = createSemanticQuery({ rows: [a], factorsOf: () => null });

      expect(query.visibilityOf(["a", "missing"])).toEqual({
        visible: [],
        hidden: [],
        missing: ["missing"],
        ambiguous: [],
        unavailable: ["a"],
      });
    });

    it("reports a repeated unavailable row id only once", () => {
      const first = row("a", "Alias", "Author", "overlay");
      const duplicate = row("a", "Alias", "Author", "overlay");
      const query = createSemanticQuery({
        rows: [first, duplicate],
        factorsOf: () => null,
      });

      expect(query.visibilityOf()).toEqual({
        visible: [],
        hidden: [],
        missing: [],
        ambiguous: [],
        unavailable: ["a"],
      });
    });

    it("separates missing and ambiguous tokens and de-duplicates repeats", () => {
      const first = row("first", "same", "first-author", "overlay");
      const second = row("second", "same", "second-author", "base");
      const query = createSemanticQuery(sources([first, second]));

      const answer = query.visibilityOf([
        "nope",
        "same",
        "nope",
        "same",
        "first-author",
      ]);
      expect(answer.missing).toEqual(["nope"]);
      expect(answer.ambiguous).toEqual(["same"]);
      expect(answer.visible.map(r => r.id)).toEqual(["first"]);
    });

    it("reports a row reached by several tokens only once", () => {
      const layer = row("a", "Alias", "Author", "overlay");
      const query = createSemanticQuery(sources([layer]));

      const answer = query.visibilityOf(["a", "Alias", "Author", "a"]);
      expect(answer.visible.map(r => r.id)).toEqual(["a"]);
      expect(answer.missing).toEqual([]);
      expect(answer.ambiguous).toEqual([]);
    });

    it("an id token wins over another row's current name", () => {
      const owner = row("roads", "Roads", "Roads", "base");
      const named = row("other", "roads", "Other", "overlay");
      const query = createSemanticQuery(sources([owner, named]));

      expect(query.visibilityOf(["roads"]).visible.map(r => r.id)).toEqual(["roads"]);
    });

    it("maps every internal factor reason to the stable public code", () => {
      const codes = [
        "declared",
        "container",
        "zoom",
        "opacity",
        "filter",
        "ancestor",
      ] as const;
      for (const code of codes) {
        const layer = row(code, code, code, "overlay");
        const query = createSemanticQuery(
          sources([layer], { [code]: { [code]: false } }),
        );
        const hidden = query.visibilityOf([code]).hidden[0];
        expect(hidden.reasonCode).toBe(code);
        expect(hidden.reason).toEqual(expect.any(String));
        expect(hidden.reason?.length).toBeGreaterThan(0);
      }
    });
  });

  describe("stub (no LayerControl)", () => {
    it("returns the design's empty answers", () => {
      const query: SemanticQuery = emptySemanticQuery();

      expect(query.resolveByName("anything")).toBeNull();
      expect(query.visibilityOf()).toEqual({
        visible: [],
        hidden: [],
        missing: [],
        ambiguous: [],
        unavailable: [],
      });
      // No LayerControl is not the same claim as "this row is missing".
      expect(query.visibilityOf(["anything"])).toEqual({
        visible: [],
        hidden: [],
        missing: [],
        ambiguous: [],
        unavailable: [],
      });
    });
  });
});
