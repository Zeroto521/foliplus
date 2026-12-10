// test/js/core/layer/model/childKey.test.ts — pure child-layer key encoding.
import { describe, expect, it } from "vitest";
import { childLayerKey } from "#core/layer/index.js";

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

  it("returns null for invalid parent or slot inputs", () => {
    expect(childLayerKey("", undefined, 0)).toBeNull();
    expect(childLayerKey("g", undefined, 0)).toBeNull();
    expect(childLayerKey("folder:overlay:f", undefined, 0)).toBeNull();
    expect(childLayerKey("group:g", undefined, -1)).toBeNull();
    expect(childLayerKey("group:g", undefined, 1.5)).toBeNull();
    expect(childLayerKey("group:g")).toBeNull();
    expect(childLayerKey("group:g", "")).toBeNull();
  });

  it("keeps sibling keys unique and cross-parent keys distinct", () => {
    const a = childLayerKey("group:g", "a", 0);
    const b = childLayerKey("group:g", "b", 1);
    const other = childLayerKey("group:h", "a", 0);
    expect(new Set([a, b, other]).size).toBe(3);
  });
});
