// test/js/core/layer/resolve/dimension/iconColor — two-stage glyph-colour seam: intent segment, else declared-or-author fallback (value only; provenance stays prov()).
import { describe, expect, it } from "vitest";
import { iconColorOf } from "#core/layer/index.js";

describe("iconColorOf", () => {
  it("reports the intent segment when any intent axis is set", () => {
    expect(
      iconColorOf({
        intent: { color: "#111111", opacity: 40 },
        declared: { color: "#222222", opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#111111", opacity: 40 });
  });

  it("keeps an opacity-only intent segment without inventing a colour from lower tiers", () => {
    // Intent segment present → fallback never consulted: the colour axis stays
    // undefined here (the writing face may still paint its own default,
    // but the read seam must not merge declared/author colour in).
    expect(
      iconColorOf({
        intent: { opacity: 25 },
        declared: { color: "#222222", opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: undefined, opacity: 25 });
  });

  it("falls back to declared colour and declared opacity when intent is absent", () => {
    expect(
      iconColorOf({
        intent: {},
        declared: { color: "#222222", opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#222222", opacity: 60 });
  });

  it("falls back to the author colour when the declaration names no colour", () => {
    expect(
      iconColorOf({
        intent: {},
        declared: { opacity: 60 },
        authorColor: "#333333",
      }),
    ).toEqual({ color: "#333333", opacity: 60 });
  });

  it("reports the author colour with undefined opacity when no tier declares an alpha", () => {
    expect(iconColorOf({ intent: {}, declared: {}, authorColor: "#333333" })).toEqual({
      color: "#333333",
      opacity: undefined,
    });
  });

  it("reports undefined when no tier supplies either axis", () => {
    expect(
      iconColorOf({ intent: {}, declared: {}, authorColor: undefined }),
    ).toBeUndefined();
  });
});
