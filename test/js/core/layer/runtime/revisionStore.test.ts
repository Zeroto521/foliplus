// test/js/core/layer/runtime/revisionStore — scoped revision lifecycle and scope rejection.
import { beforeEach, describe, expect, it } from "vitest";
import { revisionStore } from "#core/layer/runtime/revisionStore.js";

describe("revisionStore", () => {
  beforeEach(() => revisionStore.clear());

  it("starts at zero for both scopes", () => {
    expect(revisionStore.get("panel")).toBe(0);
    expect(revisionStore.get("layer:a")).toBe(0);
  });

  it("bumps monotonically and keeps panel and layer scopes independent", () => {
    expect(revisionStore.bump("layer:a")).toBe(1);
    expect(revisionStore.bump("layer:a")).toBe(2);
    expect(revisionStore.bump("layer:b")).toBe(1);
    expect(revisionStore.bump("panel")).toBe(1);
    expect(revisionStore.get("layer:a")).toBe(2);
    expect(revisionStore.get("layer:b")).toBe(1);
    expect(revisionStore.get("panel")).toBe(1);
  });

  it("delete resets one scope and clear resets everything", () => {
    revisionStore.bump("panel");
    revisionStore.bump("layer:a");
    revisionStore.bump("layer:b");
    revisionStore.delete("layer:a");
    expect(revisionStore.get("layer:a")).toBe(0);
    expect(revisionStore.get("layer:b")).toBe(1);
    expect(revisionStore.get("panel")).toBe(1);
    revisionStore.clear();
    expect(revisionStore.get("panel")).toBe(0);
    expect(revisionStore.get("layer:b")).toBe(0);
  });

  it("rejects unknown scopes including an empty layer id", () => {
    const bad = ["style:fill", "feature:a", "layer:", "", "Panel"];
    for (const scope of bad) {
      expect(() => revisionStore.get(scope as never)).toThrow(/unknown scope/);
      expect(() => revisionStore.bump(scope as never)).toThrow(/unknown scope/);
      expect(() => revisionStore.delete(scope as never)).toThrow(/unknown scope/);
    }
  });
});
