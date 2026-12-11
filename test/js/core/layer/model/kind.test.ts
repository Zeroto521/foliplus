// test/js/core/layer/model/kind.test.ts
// test/js/core/layer/model/kind.test.ts - group node keys go through one pair.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  branchDocKeyOf,
  groupBodyOf,
  parseGroupKey,
} from "#core/layer/index.js";

describe("group node key", () => {
  it("round-trips the role and the entry key", () => {
    const key = branchDocKeyOf(ORDER_KIND.GROUP, "overlay", "folder:overlay:roads");
    expect(key).toBe("group:overlay:folder:overlay:roads");
    expect(parseGroupKey(key)).toEqual({
      role: "overlay",
      entryKey: "folder:overlay:roads",
    });
  });

  it("splits on the first separator so a folder entry key survives", () => {
    expect(parseGroupKey("group:base:folder:base:a")).toEqual({
      role: "base",
      entryKey: "folder:base:a",
    });
  });

  it("returns null for keys that are not group keys", () => {
    expect(parseGroupKey("layer:roads")).toBeNull();
    expect(parseGroupKey("folder:overlay:roads")).toBeNull();
    expect(parseGroupKey("group:")).toEqual({ role: "", entryKey: "" });
    expect(parseGroupKey("group:overlay")).toEqual({
      role: "overlay",
      entryKey: "",
    });
    expect(groupBodyOf("layer:roads")).toBeNull();
    expect(groupBodyOf("group:overlay:folder:x")).toBe("overlay:folder:x");
  });
});
