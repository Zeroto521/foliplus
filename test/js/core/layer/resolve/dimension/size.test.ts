// test/js/core/layer/resolve/dimension/size — the single size read seam: intent over author, provenance tiers.
import { describe, expect, it } from "vitest";
import { sizeOf } from "#core/layer/index.js";

describe("sizeOf", () => {
  it("reports the stored intent over the author radius", () => {
    expect(sizeOf({ intent: 14, author: 8 })).toEqual({
      value: 14,
      provenance: "intent",
    });
  });

  it("falls back to the author radius when no intent is stored", () => {
    expect(sizeOf({ intent: undefined, author: 8 })).toEqual({
      value: 8,
      provenance: "author",
    });
  });

  it("reports none when neither tier supplies a radius", () => {
    expect(sizeOf({ intent: undefined, author: undefined })).toEqual({
      value: undefined,
      provenance: "none",
    });
  });

  it("keeps a zero intent as a real choice, not a fallback trigger", () => {
    expect(sizeOf({ intent: 0, author: 8 })).toEqual({
      value: 0,
      provenance: "intent",
    });
  });
});
