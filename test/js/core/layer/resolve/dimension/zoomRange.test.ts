// test/js/core/layer/resolve/dimension/zoomRange — the single zoom-range read seam: three-branch synthesis against the map band (value only; provenance stays prov()).
import { describe, expect, it } from "vitest";
import { zoomRangeOf } from "#core/layer/index.js";

const BAND = { mapMin: 3, mapMax: 18 } as const;

describe("zoomRangeOf", () => {
  it("reports the stored intent clamped into the band", () => {
    expect(zoomRangeOf({ intent: [5, 12], declared: undefined, ...BAND })).toEqual({
      min: 5,
      max: 12,
    });
  });

  it("orders a reversed stored band and clamps its ends to the rail", () => {
    expect(zoomRangeOf({ intent: [20, 0], declared: undefined, ...BAND })).toEqual({
      min: 3,
      max: 18,
    });
  });

  it("collapses a stored band entirely below the map onto the floor", () => {
    expect(zoomRangeOf({ intent: [0, 2], declared: undefined, ...BAND })).toEqual({
      min: 3,
      max: 3,
    });
  });

  it("collapses a stored band entirely above the map onto the ceiling", () => {
    expect(zoomRangeOf({ intent: [19, 25], declared: undefined, ...BAND })).toEqual({
      min: 18,
      max: 18,
    });
  });

  it("stored intent wins even when a declaration is also supplied (branch order)", () => {
    expect(
      zoomRangeOf({
        intent: [5, 12],
        declared: { min: 8, max: 9 },
        ...BAND,
      }),
    ).toEqual({ min: 5, max: 12 });
  });

  it("seeds the row from the declaration intersected with the band", () => {
    expect(
      zoomRangeOf({
        intent: undefined,
        declared: { min: 0, max: 10 },
        ...BAND,
      }),
    ).toEqual({ min: 3, max: 10 });
  });

  it("collapses a declaration that cannot meet the band onto the nearest bound", () => {
    expect(
      zoomRangeOf({
        intent: undefined,
        declared: { min: 20, max: 30 },
        ...BAND,
      }),
    ).toEqual({ min: 18, max: 18 });
    expect(
      zoomRangeOf({
        intent: undefined,
        declared: { min: 0, max: 1 },
        ...BAND,
      }),
    ).toEqual({ min: 3, max: 3 });
  });

  it("opens on the full map band when nothing is declared or stored", () => {
    expect(zoomRangeOf({ intent: undefined, declared: undefined, ...BAND })).toEqual({
      min: 3,
      max: 18,
    });
  });
});
