// test/js/core/layer/resolve/dimension/markerColor — two-stage chassis-colour seam: intent segment, else declared-or-resolved fallback (value only; provenance stays prov()).
import { describe, expect, it } from "vitest";
import { markerColorOf } from "#core/layer/index.js";

describe("markerColorOf", () => {
  it("reports the intent segment when any intent axis is set", () => {
    expect(
      markerColorOf({
        intent: { color: "#111111", opacity: 40 },
        declared: { color: "#222222", opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#111111", opacity: 40 });
  });

  it("keeps an opacity-only intent segment without merging lower-tier colour in", () => {
    expect(
      markerColorOf({
        intent: { opacity: 30 },
        declared: { color: "#222222" },
        authorColor: "#333333",
      }),
    ).toEqual({ color: undefined, opacity: 30 });
  });

  it("falls back to declared colour and declared opacity when intent is absent", () => {
    expect(
      markerColorOf({
        intent: {},
        declared: { color: "#222222", opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#222222", opacity: 60 });
  });

  it("falls back to the resolved carrier colour when the declaration is silent", () => {
    expect(
      markerColorOf({
        intent: {},
        declared: {},
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#333333", opacity: undefined });
  });

  it("reports undefined when no tier supplies either axis", () => {
    expect(
      markerColorOf({ intent: {}, declared: {}, authorColor: undefined }),
    ).toBeUndefined();
  });
});
