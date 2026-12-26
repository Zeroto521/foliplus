// test/js/core/layer/resolve/dimension/fill — the single fill read seam: per-key intent > declared > author (mode stays control-side).
import { describe, expect, it } from "vitest";
import { fillOf } from "#core/layer/index.js";
import type { ValueConfig } from "#core/layer/index.js";

const VALUE: ValueConfig = {
  field: "pop",
  method: "quantile",
  classes: 5,
  scheme: "YlOrBr",
};

const AUTHOR = { color: "#2a9d8f", opacity: 0.4 } as const;

describe("fillOf", () => {
  it("reports the intent axes over both lower tiers", () => {
    const out = fillOf({
      intent: { color: "#111111", opacity: 0.9, value: VALUE },
      declared: { color: "#222222", opacity: 0.5, value: { ...VALUE, field: "other" } },
      author: AUTHOR,
    });
    expect(out).toEqual({
      value: { color: "#111111", opacity: 0.9, value: VALUE },
      provenance: "intent",
    });
  });

  it("merges each axis independently across tiers", () => {
    const out = fillOf({
      intent: { opacity: 0.7 },
      declared: { color: "#222222", value: VALUE },
      author: AUTHOR,
    });
    expect(out).toEqual({
      value: { color: "#222222", opacity: 0.7, value: VALUE },
      provenance: "intent",
    });
  });

  it("reports the declared axes when intent is absent", () => {
    const out = fillOf({
      intent: {},
      declared: { color: "#222222", opacity: 0.5 },
      author: AUTHOR,
    });
    expect(out).toEqual({
      value: { color: "#222222", opacity: 0.5, value: undefined },
      provenance: "declared",
    });
  });

  it("falls back to the captured author base when neither tier speaks", () => {
    const out = fillOf({ intent: {}, declared: {}, author: AUTHOR });
    expect(out).toEqual({
      value: { color: "#2a9d8f", opacity: 0.4, value: undefined },
      provenance: "author",
    });
  });

  it("keeps a null author opacity when no tier supplies one", () => {
    const out = fillOf({
      intent: {},
      declared: {},
      author: { color: "#2a9d8f", opacity: null },
    });
    expect(out.value.opacity).toBeNull();
    expect(out.provenance).toBe("author");
  });
});
