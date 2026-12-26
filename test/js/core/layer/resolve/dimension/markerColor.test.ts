// test/js/core/layer/resolve/dimension/markerColor — the single marker-colour read seam: per-axis intent > declared > author.
import { describe, expect, it } from "vitest";
import { markerColorOf } from "#core/layer/index.js";

describe("markerColorOf", () => {
  it("reports the intent axes over both lower tiers", () => {
    const out = markerColorOf({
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
    const out = markerColorOf({
      intent: { opacity: 30 },
      declared: { color: "#222222" },
      author: { color: "#333333" },
    });
    expect(out.value).toEqual({ color: "#222222", opacity: 30 });
    expect(out.provenance).toBe("intent");
  });

  it("falls back to the declared face when intent is absent", () => {
    const out = markerColorOf({
      intent: {},
      declared: { color: "#222222", opacity: 60 },
      author: { color: "#333333" },
    });
    expect(out).toEqual({
      value: { color: "#222222", opacity: 60 },
      provenance: "declared",
    });
  });

  it("falls back to the resolved author chassis when neither intent nor declaration speak", () => {
    const out = markerColorOf({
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
    expect(markerColorOf({ intent: {}, declared: {}, author: {} })).toEqual({
      value: undefined,
      provenance: "none",
    });
  });
});
