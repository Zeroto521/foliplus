// test/js/core/layer/search — pure text index and tier ranking over LayerView rows.
import { describe, expect, it } from "vitest";
import {
  buildLayerSearchIndex,
  layerVisibilityCommand,
  normalizeLayerQuery,
  rankLayerSearch,
} from "#core/layer/index.js";

const row = (
  id: string | undefined,
  name: string,
  order: number,
  extra: object = {},
) => ({
  key: id ?? `folder:${name}`,
  id,
  kind: id === undefined ? "folder" : "layer",
  name,
  role: "overlay",
  parentKey: null,
  path: [],
  order,
  ...extra,
});

describe("core/layer/search", () => {
  it("normalizes full-width and mixed-case queries", () => {
    expect(normalizeLayerQuery("  ＧＲＩＤ  ")).toBe("grid");
  });

  it("indexes only rows carrying the public layer id", () => {
    const index = buildLayerSearchIndex({
      rows: [row("a", "Alpha", 2), row(undefined, "Folder", 0)] as never,
      version: 1,
    });
    expect(index.map(entry => entry.id)).toEqual(["a"]);
    expect(index[0].order).toBe(2);
  });

  it("ranks prefix tiers before substring hits and keeps view order inside a tier", () => {
    const index = buildLayerSearchIndex({
      rows: [
        row("a", "Alpha Bridge", 0),
        row("b", "Alpha Tower", 1),
        row("c", "Old Alpha", 2),
        row("d", "Zeta", 3),
      ] as never,
      version: 1,
    });
    expect(rankLayerSearch(index, "Alpha", 10).map(hit => hit.entry.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(rankLayerSearch(index, "alpha", 10)[0].matchedBy).toBe("name");
    expect(rankLayerSearch(index, "", 2)).toHaveLength(2);
    expect(rankLayerSearch(index, "Alpha", 1)).toHaveLength(1);
  });

  it("matches full-width indexed fields against a normalized query", () => {
    // Normalization is one function for both sides: name, authorName, path
    // and id all fold NFKC, while the query is NFKC + lowercased.
    const index = buildLayerSearchIndex({
      rows: [
        row("id-1", "ＡＢＣ Riverside", 0, {
          authorName: "ＡＢＣ Maker",
          path: ["ＡＢＣ District"],
        }),
        row("ＩＤ-2", "Zeta", 1),
      ] as never,
      version: 1,
    });
    expect(rankLayerSearch(index, "abc", 10).map(hit => hit.entry.id)).toContain(
      "id-1",
    );
    expect(rankLayerSearch(index, "ＡＢＣ", 10).map(hit => hit.entry.id)).toContain(
      "id-1",
    );
    expect(rankLayerSearch(index, "id-2", 10).map(hit => hit.entry.id)).toContain(
      "ＩＤ-2",
    );
  });

  it("builds the single reveal-command payload", () => {
    expect(layerVisibilityCommand("a", false)).toEqual({
      kind: "visibility",
      id: "a",
      visible: false,
      uiIntent: "reveal",
      source: "search",
    });
  });
});
