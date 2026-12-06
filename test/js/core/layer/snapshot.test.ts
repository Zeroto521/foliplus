// Unit tests for core/layer/snapshot — the layer's point snapshot builder.
//
// The builder walks every leaf exactly once, dedupes by `L.stamp`, skips
// label leaves, and normalises each marker's numeric fields to one flat
// record. Numeric strictness is shared across the data layer
// (`typeof v === "number" && Number.isFinite(v)`), so a NaN or ±Infinity
// in a source field never reaches a predicate.
//
// A same-key collision between an explicit contract (`value` or
// `options.value`) and a numeric `feature.properties.<key>` warns once
// per layer, not once per point — the Set dedupes across the walk so a
// hot layer does not spam the console.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotFromPoints } from "#core/layer/index.js";

// Minimal Leaflet classes for `instanceof` checks in the builder. The
// base setup does not install `L.Marker` (only `L.marker` factory and
// `L.CircleMarker`), so each test file that reaches `instanceof` brings
// its own class stubs.
class Marker {}

class CircleMarker {}

beforeEach(() => {
  window.L.Marker = Marker;
  window.L.CircleMarker = CircleMarker;
  // A fresh stamp counter — a shared id across the walk collapses distinct
  // markers into one row, which is what the dedupe test needs to exercise.
  let id = 0;
  window.L.stamp = vi.fn(() => ++id);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A marker instance the builder recognises. Options are set via Object
// assignment because the class stubs have no field declarations.
const makeMarker = (opts: {
  lat?: number;
  lng?: number;
  value?: number;
  options?: { value?: number };
  feature?: { properties?: Record<string, unknown> };
  isLabel?: boolean;
}): L.Marker => {
  const m = new Marker() as any;
  m.getLatLng = () => ({ lat: opts.lat ?? 0, lng: opts.lng ?? 0 });
  if (opts.value !== undefined) m.value = opts.value;
  if (opts.options !== undefined) m.options = opts.options;
  if (opts.feature !== undefined) m.feature = opts.feature;
  if (opts.isLabel !== undefined) m.isLabel = opts.isLabel;
  return m;
};

describe("snapshotFromPoints (component-owned extraction)", () => {
  const pt = (fields: Record<string, unknown>, value?: number) => {
    const marker = makeMarker({
      lat: 1,
      lng: 2,
      feature: { properties: fields },
      value,
    });
    return { lat: 1, lng: 2, marker };
  };

  it("normalises fields, keeps walk order, and accumulates ranges", () => {
    const snap = snapshotFromPoints([pt({ b: 10 }, 42), pt({ a: 2 }), pt({ a: 30 })]);
    expect(snap.numericFields).toEqual(["value", "b", "a"]);
    expect(snap.ranges).toEqual({ value: [42, 42], b: [10, 10], a: [2, 30] });
    expect(snap.points.map(p => p.fields)).toEqual([
      { value: 42, b: 10 },
      { a: 2 },
      { a: 30 },
    ]);
  });

  it("works without a logger and for an empty point list", () => {
    expect(snapshotFromPoints([])).toEqual({
      points: [],
      numericFields: [],
      ranges: {},
    });
    const snap = snapshotFromPoints([pt({ a: 1 })]);
    expect(snap.ranges).toEqual({ a: [1, 1] });
  });

  it("is the shared normaliser (value wins over properties)", () => {
    const marker = makeMarker({
      value: 42,
      feature: { properties: { value: 7, other: 3 } },
    });
    const snap = snapshotFromPoints([{ lat: 1, lng: 2, marker }]);
    expect(snap.points[0].fields).toEqual({ value: 42, other: 3 });
  });
});
