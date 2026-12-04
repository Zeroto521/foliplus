// test/js/core/layer/resolve/dimension/label — the single label read seam: merge precedence, provenance and provider-key translation.
import { describe, expect, it } from "vitest";
import { labelFromProvider, labelOf } from "#core/layer/index.js";
import type { LabelConfig } from "#core/layer/index.js";

const DEFAULT_LABEL: LabelConfig = {
  show: false,
  field: "",
  color: "#ffffff",
  size: 11,
  format: "auto",
  collide: true,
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
      declared: { show: true, field: "count" },
    });
    expect(out.value).toEqual({
      ...DEFAULT_LABEL,
      show: true,
      field: "count",
    });
    expect(out.provenance).toBe("declared");
  });

  it("merges the user intent over both lower layers", () => {
    const out = labelOf({
      defaults: DEFAULT_LABEL,
      declared: { show: true, color: "#111111", size: 20 },
      intent: { color: "#222222", size: 9 },
    });
    expect(out.value.color).toBe("#222222");
    expect(out.value.size).toBe(9);
    expect(out.value.show).toBe(true);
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

describe("labelFromProvider", () => {
  const base = labelOf({ defaults: DEFAULT_LABEL });

  it("overlays the provider's label keys as declared", () => {
    const out = labelFromProvider(base, {
      labelShow: true,
      labelColor: "#abcdef",
      labelSize: 14,
      labelFormat: "percent",
      labelCollide: false,
    });
    expect(out.value).toEqual({
      ...DEFAULT_LABEL,
      show: true,
      color: "#abcdef",
      size: 14,
      format: "percent",
      collide: false,
    });
    expect(out.provenance).toBe("declared");
  });

  it("keeps the base provenance when the provider supplies nothing", () => {
    expect(labelFromProvider(base, {}).provenance).toBe("author");
    expect(labelFromProvider(base, { opacity: 0.5 }).provenance).toBe("author");
  });

  it("drops a value of the wrong type instead of writing it", () => {
    const out = labelFromProvider(base, {
      labelShow: true,
      labelColor: 42,
      labelSize: "14",
      labelFormat: "{name}: {value}",
      labelCollide: "yes",
    });
    expect(out.value).toEqual({ ...DEFAULT_LABEL, show: true });
    expect(out.provenance).toBe("declared");
  });

  it("a provider key the label config does not own is ignored", () => {
    const out = labelFromProvider(base, { borderWeight: 8, labelSize: 12 });
    expect("borderWeight" in out.value).toBe(false);
    expect(out.value.size).toBe(12);
  });

  it("reports whether the provider supplied anything", () => {
    expect(labelFromProvider(base, {}).supplied).toBe(false);
    expect(labelFromProvider(base, { labelShow: true }).supplied).toBe(true);
    // A value of the wrong type is not a supply.
    expect(labelFromProvider(base, { labelShow: "yes" }).supplied).toBe(false);
  });
});
