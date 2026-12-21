// test/js/core/lifecycle/componentIdentity.test.ts - the stem-derived identity record.
import { describe, expect, it } from "vitest";
import { identityOf } from "#core/lifecycle/index.js";

describe("identityOf", () => {
  it("derives the namespace, artifact prefix and storage suffix from the stem", () => {
    expect(identityOf("heatmap")).toEqual({
      namespace: "foliplus.heatmap",
      idPrefix: "foliplus_heatmap",
      storageSuffix: "heatmap",
    });
  });

  it("derives the storage suffix from the stem", () => {
    expect(identityOf("export").namespace).toBe("foliplus.export");
    expect(identityOf("export").storageSuffix).toBe("export");
  });

  it("returns a frozen record", () => {
    const identity = identityOf("layer");
    expect(Object.isFrozen(identity)).toBe(true);
    expect(() => {
      (identity as { namespace: string }).namespace = "x";
    }).toThrow();
  });
});
