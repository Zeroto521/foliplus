// test/js/control/LayerControl/domain/filterCache.test.ts
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import type { LayerFilterFeatures } from "#core/layer/index.js";
import { FilterCache } from "#control/LayerControl/domain/filterCache.js";

const snapshot = (total: number): LayerFilterFeatures =>
  asDouble<LayerFilterFeatures>({
    features: [],
    numericFields: [],
    enumFields: [],
    total,
  });

describe("FilterCache", () => {
  it("starts at revision 0 with no snapshot", () => {
    const cache = new FilterCache();
    expect(cache.getRevision("a")).toBe(0);
    expect(cache.getFeatures("a")).toBeUndefined();
    expect(cache.getFresh("a")).toBeUndefined();
  });

  it("records a snapshot as built at the current revision", () => {
    const cache = new FilterCache();
    const features = snapshot(3);
    cache.setFeatures("a", features);
    expect(cache.getFeatures("a")).toBe(features);
    expect(cache.getFresh("a")).toBe(features);
  });

  it("invalidate bumps the revision, hands back the stale feature list and makes getFresh miss", () => {
    const cache = new FilterCache();
    const features = snapshot(3);
    cache.setFeatures("a", features);
    const stale = cache.invalidate("a");
    expect(stale).toBe(features.features);
    expect(cache.getRevision("a")).toBe(1);
    // The snapshot itself is kept (only its revision moved) so a caller that
    // needs the old row can still read it...
    expect(cache.getFeatures("a")).toBe(features);
    // ...but it no longer answers as fresh.
    expect(cache.getFresh("a")).toBeUndefined();
  });

  it("a rebuild at the new revision hits again", () => {
    const cache = new FilterCache();
    cache.setFeatures("a", snapshot(1));
    cache.invalidate("a");
    const rebuilt = snapshot(2);
    cache.setFeatures("a", rebuilt);
    expect(cache.getFresh("a")).toBe(rebuilt);
  });

  it("invalidating an unknown id still records the bump", () => {
    const cache = new FilterCache();
    expect(cache.invalidate("a")).toBeUndefined();
    expect(cache.getRevision("a")).toBe(1);
  });

  it("deleteFeatures drops the snapshot but keeps the revision", () => {
    const cache = new FilterCache();
    cache.setFeatures("a", snapshot(1));
    cache.invalidate("a");
    cache.deleteFeatures("a");
    expect(cache.getFeatures("a")).toBeUndefined();
    expect(cache.getRevision("a")).toBe(1);
  });

  it("keeps one row per layer id", () => {
    const cache = new FilterCache();
    const a = snapshot(1);
    const b = snapshot(2);
    cache.setFeatures("a", a);
    cache.setFeatures("b", b);
    cache.invalidate("a");
    expect(cache.getRevision("a")).toBe(1);
    expect(cache.getRevision("b")).toBe(0);
    expect(cache.getFresh("b")).toBe(b);
  });

  it("drop removes the whole row; clear removes every row", () => {
    const cache = new FilterCache();
    cache.setFeatures("a", snapshot(1));
    cache.invalidate("a");
    cache.dispose("a");
    expect(cache.getRevision("a")).toBe(0);
    expect(cache.getFeatures("a")).toBeUndefined();

    cache.setFeatures("a", snapshot(1));
    cache.setFeatures("b", snapshot(2));
    cache.clear();
    expect(cache.getRevision("a")).toBe(0);
    expect(cache.getFeatures("b")).toBeUndefined();
  });
});
