// test/js/core/layer/resolve/dimension/iconColor — the single icon-colour read seam: per-axis intent > declared > author.
import { describe, expect, it } from "vitest";
import { iconColorOf } from "#core/layer/index.js";

describe("iconColorOf", () => {
  it("reports the intent axes over both lower tiers", () => {
    const out = iconColorOf({
      intent: { color: "#111111", opacity: 40 },
      declared: { color: "#222222", opacity: 60 },
      author: { color: "#333333" },
    });
    expect(out).toEqual({
      value: { color: "#111111", opacity: 40 },
      provenance: "intent",
    });
  });

  it("merges each axis independently across tiers", () => {
    const out = iconColorOf({
      intent: { color: "#111111" },
      declared: { opacity: 60 },
      author: { color: "#333333" },
    });
    expect(out.value).toEqual({ color: "#111111", opacity: 60 });
    expect(out.provenance).toBe("intent");
  });

  it("falls back to the declared face when intent is absent", () => {
    const out = iconColorOf({
      intent: {},
      declared: { color: "#222222", opacity: 60 },
      author: { color: "#333333" },
    });
    expect(out).toEqual({
      value: { color: "#222222", opacity: 60 },
      provenance: "declared",
    });
  });

  it("falls back to the author paint when neither intent nor declaration speak", () => {
    const out = iconColorOf({
      intent: {},
      declared: {},
      author: { color: "#333333" },
    });
    expect(out).toEqual({
      value: { color: "#333333", opacity: undefined },
      provenance: "author",
    });
  });

  it("reports none with no value when no tier supplies either axis", () => {
    expect(iconColorOf({ intent: {}, declared: {}, author: {} })).toEqual({
      value: undefined,
      provenance: "none",
    });
  });

  it("keeps an opacity-only intent as a value without inventing a colour", () => {
    const out = iconColorOf({
      intent: { opacity: 25 },
      declared: {},
      author: {},
    });
    expect(out).toEqual({
      value: { color: undefined, opacity: 25 },
      provenance: "intent",
    });
  });
});
