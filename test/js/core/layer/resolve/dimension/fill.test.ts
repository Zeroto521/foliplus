// test/js/core/layer/resolve/dimension/fill — the single fill read seam: per-key intent > declared > author, value only (mode stays control-side, provenance stays prov()).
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
    expect(
      fillOf({
        intent: { color: "#111111", opacity: 0.9, value: VALUE },
        declared: {
          color: "#222222",
          opacity: 0.5,
          value: { ...VALUE, field: "other" },
        },
        author: AUTHOR,
      }),
    ).toEqual({ color: "#111111", opacity: 0.9, value: VALUE });
  });

  it("merges each axis independently across tiers", () => {
    expect(
      fillOf({
        intent: { opacity: 0.7 },
        declared: { color: "#222222", value: VALUE },
        author: AUTHOR,
      }),
    ).toEqual({ color: "#222222", opacity: 0.7, value: VALUE });
  });

  it("reports the declared axes when intent is absent", () => {
    expect(
      fillOf({
        intent: {},
        declared: { color: "#222222", opacity: 0.5 },
        author: AUTHOR,
      }),
    ).toEqual({ color: "#222222", opacity: 0.5, value: undefined });
  });

  it("falls back to the captured author base when neither tier speaks", () => {
    expect(fillOf({ intent: {}, declared: {}, author: AUTHOR })).toEqual({
      color: "#2a9d8f",
      opacity: 0.4,
      value: undefined,
    });
  });

  it("keeps a null author opacity when no tier supplies one", () => {
    expect(
      fillOf({
        intent: {},
        declared: {},
        author: { color: "#2a9d8f", opacity: null },
      }).opacity,
    ).toBeNull();
  });
});
