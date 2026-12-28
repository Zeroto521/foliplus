// test/js/core/layer/resolve/dimension/label — the single label read seam: merge precedence, provenance and provider-key translation.
import { describe, expect, it } from "vitest";
import { type LabelConfig, labelOf } from "#core/layer/index.js";

const DEFAULT_LABEL: LabelConfig = {
  is_shown: false,
  field: "",
  color: "#ffffff",
  size: 11,
  format: "auto",
  is_collision_avoided: true,
};

describe("labelOf", () => {
  it("reports the built-in defaults as author provenance", () => {
    const out = labelOf({ defaults: DEFAULT_LABEL });
    expect(out.value).toEqual(DEFAULT_LABEL);
    expect(out.provenance).toBe("author");
  });

  it("merges the author declaration over the defaults", () => {
    const out = labelOf({
      defaults: DEFAULT_LABEL,
      declared: { is_shown: true, field: "count" },
    });
    expect(out.value).toEqual({
      ...DEFAULT_LABEL,
      is_shown: true,
      field: "count",
    });
    expect(out.provenance).toBe("declared");
  });

  it("merges the user intent over both lower layers", () => {
    const out = labelOf({
      defaults: DEFAULT_LABEL,
      declared: { is_shown: true, color: "#111111", size: 20 },
      intent: { color: "#222222", size: 9 },
    });
    expect(out.value.color).toBe("#222222");
    expect(out.value.size).toBe(9);
    expect(out.value.is_shown).toBe(true);
    expect(out.provenance).toBe("intent");
  });

  it("an empty declaration or intent contributes nothing", () => {
    const out = labelOf({
      defaults: DEFAULT_LABEL,
      declared: {},
      intent: {},
    });
    expect(out.value).toEqual(DEFAULT_LABEL);
    expect(out.provenance).toBe("author");
  });

  it("keeps a declaration's untouched keys at the lower value", () => {
    const out = labelOf({
      defaults: DEFAULT_LABEL,
      declared: { field: "count" },
      intent: { size: 14 },
    });
    expect(out.value).toEqual({
      ...DEFAULT_LABEL,
      field: "count",
      size: 14,
    });
  });
});
