// test/js/control/LayerControl/ui/listPanel/rowPatch — pure keyed frame diff.
import { asDouble } from "../../../../fixture.js";
import { describe, expect, it } from "vitest";
import { ROW_KIND } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import type { RowModel } from "#control/LayerControl/ui/listPanel/rowModel.js";
import { computeRowPatch } from "#control/LayerControl/ui/listPanel/rowPatch.js";

const row = (
  key: string,
  kind: (typeof ROW_KIND)[keyof typeof ROW_KIND] = ROW_KIND.LAYER,
): RowModel =>
  asDouble<RowModel>({
    key,
    kind,
    depth: 0,
    parentKey: null,
    role: "overlay",
    folded: false,
    hiddenByAncestor: false,
    ariaExpanded: null,
  });

describe("computeRowPatch", () => {
  it("creates absent keys in desired order", () => {
    const patch = computeRowPatch([], [row("layer:a"), row("layer:b")]);
    expect(patch.creates.map(r => r.key)).toEqual(["layer:a", "layer:b"]);
    expect(patch.paints).toEqual([]);
    expect(patch.order).toEqual(["layer:a", "layer:b"]);
  });

  it("paints mounted keys and leaves strays and GROUP rows alone", () => {
    const a = row("layer:a");
    const group = row("group:x", ROW_KIND.GROUP);
    const patch = computeRowPatch(["layer:a", "stray"], [a, group]);
    expect(patch.creates).toEqual([]);
    expect(patch.paints.map(r => r.key)).toEqual(["layer:a"]);
    expect(patch.order).toEqual(["layer:a"]);
  });

  it("never emits a stale mounted key", () => {
    const patch = computeRowPatch(["layer:a", "layer:b"], [row("layer:a")]);
    expect(patch.order).toEqual(["layer:a"]);
  });
});
