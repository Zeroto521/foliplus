// test/js/control/LayerControl/ui/paintAdapter — the panel's paint verdict.
//
// `paintsNow` must not gather a second time: the six factors come from
// `visibilityQueryOf`. These tests pin that reuse plus the two facts the old
// ad-hoc reads disagreed on (a layer off the map, and a layer at opacity 0).
import { initFixture } from "./fixture.js";
import { beforeEach, describe, expect, it } from "vitest";
import { HIDDEN } from "#core/layer/index.js";
import { setIntent } from "#control/LayerControl/ui/intent.js";
import { basePaints } from "#control/LayerControl/ui/listPanel/visibility.js";
import { paintsNow } from "#control/LayerControl/ui/paintAdapter.js";

/** A plain vector leaf: no fill/zoom carrier, so the read stays about the
 *  visibility facts rather than a geometry body. */
const leafOf = (options: Record<string, unknown> = {}) => ({
  options,
  setStyle: () => undefined,
  getRadius: () => 5,
});

const layerOf = (
  layerOptions: Record<string, unknown> = {},
  leafOptions: Record<string, unknown> = {},
) => ({
  options: layerOptions,
  eachLayer: (cb: (leaf: unknown) => void) => cb(leafOf(leafOptions)),
});

const dataOf = (id = "p1", layerOptions: Record<string, unknown> = {}) => [
  { id, name: "P", role: "overlay" as const, layer: layerOf(layerOptions) },
];

describe("paintsNow", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("paints a layer that is on the map, in range and opaque", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    expect(paintsNow(ui, manager.layerRegistry.get("p1")!)).toBe(true);
  });

  it("stops painting when the map does not hold the layer", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(false);
    expect(paintsNow(ui, manager.layerRegistry.get("p1")!)).toBe(false);
  });

  it("keeps painting when only the intent flag says hidden", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    setIntent(ui, "p1", "visible", false);
    const info = manager.layerRegistry.get("p1")!;
    // The paint composition deliberately excludes `declared`: a hidden
    // layer still on the map paints until the executor removes it.
    expect(manager.visibilityQueryOf("p1")!.factors.declared).toBe(false);
    expect(paintsNow(ui, info)).toBe(true);
  });

  it("stops painting at opacity 0", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    setIntent(ui, "p1", "opacity", 0);
    expect(paintsNow(ui, manager.layerRegistry.get("p1")!)).toBe(false);
  });

  it("stops painting outside the layer own zoom range", () => {
    const { manager, ui, map } = initFixture({
      initialZoom: 5,
      data: dataOf("p1", { minZoom: 20, maxZoom: 21 }),
    });
    map.hasLayer.mockReturnValue(true);
    expect(paintsNow(ui, manager.layerRegistry.get("p1")!)).toBe(false);
  });
});

describe("against the pre-observation read", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("agrees with basePaints while the layer is on the map", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    const info = manager.layerRegistry.get("p1")!;
    expect(basePaints(ui, info)).toBe(paintsNow(ui, info));
  });

  it("both reads hide a layer whose face carries HIDDEN", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    const face = document.createElement("div");
    face.classList.add(HIDDEN);
    map.getPane.mockReturnValue(face);
    const info = manager.layerRegistry.get("p1")!;
    // The hatch and the observation now share one gather: a hidden face is a
    // paint fact for both, not a disagreement waiting for a follow-up PR.
    expect(paintsNow(ui, info)).toBe(false);
    expect(basePaints(ui, info)).toBe(false);
  });

  it("answers without a controller gather", () => {
    const { manager, ui, map } = initFixture({ data: dataOf() });
    map.hasLayer.mockReturnValue(true);
    const info = manager.layerRegistry.get("p1")!;
    const bare = ui.c as unknown as { visibilityQueryOf?: unknown };
    bare.visibilityQueryOf = undefined;
    expect(paintsNow(ui, info)).toBe(false);
  });
  it("agrees with basePaints on an author-declared opacity", () => {
    const { manager, ui, map } = initFixture({
      data: dataOf("p1", { foliplus: { opacity: 0 } }),
    });
    map.hasLayer.mockReturnValue(true);
    const info = manager.layerRegistry.get("p1")!;
    // Both reads now route through resolvePaintOpacity with the declared
    // value: the shared visibility gather and basePaints converge instead of
    // disagreeing on an author-declared opacity.
    expect(basePaints(ui, info)).toBe(false);
    expect(paintsNow(ui, info)).toBe(basePaints(ui, info));
  });
});
