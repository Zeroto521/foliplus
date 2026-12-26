// test/js/core/layer/resolve/dimension/zoomRange — the single zoom-range read seam: three-branch synthesis against the map band.
import { describe, expect, it } from "vitest";
import { zoomRangeOf } from "#core/layer/index.js";

const BAND = { mapMin: 3, mapMax: 18 } as const;

describe("zoomRangeOf", () => {
  it("reports the stored intent clamped into the band", () => {
    const out = zoomRangeOf({ intent: [5, 12], declared: undefined, ...BAND });
    expect(out).toEqual({ value: { min: 5, max: 12 }, provenance: "intent" });
  });

  it("orders a reversed stored band and clamps its ends to the rail", () => {
    const out = zoomRangeOf({ intent: [20, 0], declared: undefined, ...BAND });
    expect(out.value).toEqual({ min: 3, max: 18 });
    expect(out.provenance).toBe("intent");
  });

  it("collapses a stored band entirely below the map onto the floor", () => {
    expect(zoomRangeOf({ intent: [0, 2], declared: undefined, ...BAND }).value).toEqual(
      { min: 3, max: 3 },
    );
  });

  it("collapses a stored band entirely above the map onto the ceiling", () => {
    expect(
      zoomRangeOf({ intent: [19, 25], declared: undefined, ...BAND }).value,
    ).toEqual({ min: 18, max: 18 });
  });

  it("seeds the row from the declaration intersected with the band", () => {
    const out = zoomRangeOf({
      intent: undefined,
      declared: { min: 0, max: 10 },
      ...BAND,
    });
    expect(out).toEqual({ value: { min: 3, max: 10 }, provenance: "author" });
  });

  it("collapses a declaration that cannot meet the band onto the nearest bound", () => {
    expect(
      zoomRangeOf({
        intent: undefined,
        declared: { min: 20, max: 30 },
        ...BAND,
      }).value,
    ).toEqual({ min: 18, max: 18 });
    expect(
      zoomRangeOf({
        intent: undefined,
        declared: { min: 0, max: 1 },
        ...BAND,
      }).value,
    ).toEqual({ min: 3, max: 3 });
  });

  it("opens on the full map band when nothing is declared or stored", () => {
    const out = zoomRangeOf({ intent: undefined, declared: undefined, ...BAND });
    expect(out).toEqual({ value: { min: 3, max: 18 }, provenance: "author" });
  });
});
