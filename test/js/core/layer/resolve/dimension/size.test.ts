// test/js/core/layer/resolve/dimension/size — the single size read seam: intent over author, value only (provenance stays prov()).
import { describe, expect, it } from "vitest";
import { sizeOf } from "#core/layer/index.js";

describe("sizeOf", () => {
  it("reports the stored intent over the author radius", () => {
    expect(sizeOf({ intent: 14, author: 8 })).toBe(14);
  });

  it("falls back to the author radius when no intent is stored", () => {
    expect(sizeOf({ intent: undefined, author: 8 })).toBe(8);
  });

  it("keeps a zero intent as a real choice, not a fallback trigger", () => {
    expect(sizeOf({ intent: 0, author: 8 })).toBe(0);
  });
});
