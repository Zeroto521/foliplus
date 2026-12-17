// Unit tests for core/layer/snapshot - the pure-data point snapshot builder.
//
// The builder takes one plain-data point per feature (lat/lng plus the walk's
// already-normalised numeric fields), keeps walk order, and computes the
// field list and ranges in the same pass. Numeric strictness belongs to the
// feature walk that produces the fields; this module only summarises them.
import { describe, expect, it } from "vitest";
import { snapshotFromFeatures } from "#core/layer/index.js";

const point = (lat: number, lng: number, fields: Record<string, number>) => ({
  lat,
  lng,
  fields,
});

describe("snapshotFromFeatures", () => {
  it("keeps walk order and one point per feature", () => {
    const snap = snapshotFromFeatures([
      point(1, 2, { value: 3 }),
      point(4, 5, {}),
    ]);
    expect(snap.points.map(p => [p.lat, p.lng])).toEqual([
      [1, 2],
      [4, 5],
    ]);
  });

  it("collects field names in first-seen order and their ranges", () => {
    const snap = snapshotFromFeatures([
      point(0, 0, { score: 5, value: 2 }),
      point(1, 1, { score: 1, price: 9 }),
    ]);
    expect(snap.numericFields).toEqual(["score", "value", "price"]);
    expect(snap.ranges).toEqual({
      score: [1, 5],
      value: [2, 2],
      price: [9, 9],
    });
  });

  it("returns an empty snapshot for an empty walk", () => {
    const snap = snapshotFromFeatures([]);
    expect(snap.points).toEqual([]);
    expect(snap.numericFields).toEqual([]);
    expect(snap.ranges).toEqual({});
  });
});
