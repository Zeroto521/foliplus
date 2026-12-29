// test/js/core/layer/runtime/revisionStore — scoped revision lifecycle, per-map isolation and scope rejection.
import { beforeEach, describe, expect, it } from "vitest";
import { revisionStore } from "#core/layer/index.js";

/** Opaque per-map identity tokens: the store never inspects them. */
let mapA: object;
let mapB: object;

describe("revisionStore", () => {
  // Fresh owner tokens per test: the store is page-global, so isolation comes
  // from a new owner, never from resetting production state.
  beforeEach(() => {
    mapA = {};
    mapB = {};
  });

  it("starts at zero for every layer scope", () => {
    expect(revisionStore.get("layer:a", mapA)).toBe(0);
    expect(revisionStore.get("layer:b", mapA)).toBe(0);
  });

  it("bumps monotonically and keeps layer scopes independent", () => {
    expect(revisionStore.bump("layer:a", mapA)).toBe(1);
    expect(revisionStore.bump("layer:a", mapA)).toBe(2);
    expect(revisionStore.bump("layer:b", mapA)).toBe(1);
    expect(revisionStore.get("layer:a", mapA)).toBe(2);
    expect(revisionStore.get("layer:b", mapA)).toBe(1);
  });

  it("delete resets one scope and leaves its siblings", () => {
    revisionStore.bump("layer:a", mapA);
    revisionStore.bump("layer:b", mapA);
    revisionStore.delete("layer:a", mapA);
    expect(revisionStore.get("layer:a", mapA)).toBe(0);
    expect(revisionStore.get("layer:b", mapA)).toBe(1);
    // A fresh owner is the isolation boundary; there is no global reset.
    expect(revisionStore.get("layer:b", {})).toBe(0);
  });

  it("keeps another map's revision when one map forgets a shared layer (R4)", () => {
    revisionStore.bump("layer:a", mapA);
    revisionStore.bump("layer:a", mapA);
    revisionStore.bump("layer:a", mapB);
    revisionStore.delete("layer:a", mapA);
    expect(revisionStore.get("layer:a", mapA)).toBe(0);
    expect(revisionStore.get("layer:a", mapB)).toBe(1);
  });

  it("a bump on one map leaves the other map's revision (R1)", () => {
    // The count-only invalidation path (`notifyDataChanged(id, "count")`) takes
    // the same bump primitive, so the owner key is what keeps a count-only
    // invalidation from moving a second map's cached version.
    revisionStore.bump("layer:a", mapA);
    expect(revisionStore.get("layer:a", mapB)).toBe(0);
  });

  it("rejects unknown scopes including an empty layer id", () => {
    const bad = ["style:fill", "feature:a", "layer:", "", "Panel", "panel"];
    for (const scope of bad) {
      expect(() => revisionStore.get(scope, mapA)).toThrow(/unknown scope/);
      expect(() => revisionStore.bump(scope, mapA)).toThrow(/unknown scope/);
      expect(() => revisionStore.delete(scope, mapA)).toThrow(/unknown scope/);
    }
  });
});
