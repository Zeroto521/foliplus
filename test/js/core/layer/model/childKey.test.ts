// test/js/core/layer/model/childKey.test.ts — pure child-layer key encoding and strict parsing.
import { describe, expect, it } from "vitest";
import { type ChildLayerKey, childLayerKey } from "#core/layer/index.js";
import { parseChildLayerKey } from "#core/layer/model/childKey.js";

describe("childLayerKey", () => {
  it("uses the slot fallback when no author id is declared", () => {
    expect(childLayerKey("group:g", undefined, 2)).toBe("layer:group:g::slot:2");
    expect(childLayerKey("group:g", undefined, 0)).toBe("layer:group:g::slot:0");
  });

  it("prefers the author id over the slot", () => {
    expect(childLayerKey("group:g", "roads", 7)).toBe("layer:group:g::roads");
    expect(childLayerKey("group:g", "roads", 7)).toBe(
      childLayerKey("group:g", "roads", 99),
    );
  });

  it("round-trips a single-colon author id", () => {
    const key = childLayerKey("group:g", "roads:east", 1);
    expect(key).toBe("layer:group:g::roads:east");
    expect(parseChildLayerKey(key!)).toEqual({
      parentKey: "group:g",
      authorId: "roads:east",
    });
  });

  it("round-trips a nested parent key containing the separator", () => {
    const parent = "layer:group:g::slot:0";
    const key = childLayerKey(parent, "leaf", 0);
    expect(key).toBe("layer:layer:group:g::slot:0::leaf");
    expect(parseChildLayerKey(key!)).toEqual({ parentKey: parent, authorId: "leaf" });
  });

  it("rejects a non-string key at the runtime boundary", () => {
    // The decoder is called with persisted/third-party values; its typeof guard
    // is the boundary that keeps a non-string out of the prefix match.
    expect(parseChildLayerKey(42 as unknown as string)).toBeNull();
    expect(parseChildLayerKey(null as unknown as string)).toBeNull();
  });

  it("rejects an author id containing the reserved :: separator", () => {
    expect(childLayerKey("group:g", "roads::east", 1)).toBeNull();
    expect(parseChildLayerKey("layer:group:g::roads::east")).toBeNull();
  });

  it("rejects slot-shaped and stamp-shaped author ids", () => {
    expect(childLayerKey("group:g", "slot:3", 1)).toBeNull();
    expect(parseChildLayerKey("layer:group:g::slot:03")).toBeNull();
    expect(childLayerKey("group:g", "123", 1)).toBeNull();
    expect(parseChildLayerKey("layer:group:g::123")).toBeNull();
  });

  it("rejects an unsafe-integer slot body", () => {
    expect(parseChildLayerKey("layer:group:g::slot:9007199254740993")).toBeNull();
  });

  it("rejects a malformed nested layer parent", () => {
    expect(parseChildLayerKey("layer:bad::slot:0")).toBeNull();
  });

  it("returns null for invalid parent or slot inputs", () => {
    expect(childLayerKey("", undefined, 0)).toBeNull();
    expect(childLayerKey("g", undefined, 0)).toBeNull();
    expect(childLayerKey("folder:overlay:f", undefined, 0)).toBeNull();
    expect(childLayerKey("group:g", undefined, -1)).toBeNull();
    expect(childLayerKey("group:g", undefined, 1.5)).toBeNull();
    expect(childLayerKey("group:g")).toBeNull();
    expect(childLayerKey("group:g", "")).toBeNull();
  });

  it("parses the slot fallback without inventing an author id", () => {
    const parsed: ChildLayerKey | null = parseChildLayerKey("layer:group:g::slot:4");
    expect(parsed).toEqual({
      parentKey: "group:g",
      slot: 4,
    });
  });

  it("returns null for malformed or non-child keys", () => {
    expect(parseChildLayerKey("layer:a")).toBeNull();
    expect(parseChildLayerKey("group:g::slot:0")).toBeNull();
    expect(parseChildLayerKey("layer:group:g::")).toBeNull();
    expect(parseChildLayerKey("layer:group:g::slot:-1")).toBeNull();
    expect(parseChildLayerKey("layer:group:g::slot:1e2")).toBeNull();
    expect(parseChildLayerKey("layer:group:g::slot:01")).toBeNull();
    expect(parseChildLayerKey("")).toBeNull();
  });

  it("keeps sibling keys unique and cross-parent keys distinct", () => {
    const a = childLayerKey("group:g", "a", 0);
    const b = childLayerKey("group:g", "b", 1);
    const other = childLayerKey("group:h", "a", 0);
    expect(new Set([a, b, other]).size).toBe(3);
  });
});
