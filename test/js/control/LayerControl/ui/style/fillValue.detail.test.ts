// test/js/control/LayerControl/ui/style/fillValue — value-based fill rendering.
// Canonical file: the applyValueFill paint/replay behavior stays here; the
// mode-resolution, detail-row and migration-contract aspects are siblings.
import {
  intentValues,
  makeFeatureLayer,
  makeRamp,
  makeUI,
  mockGetIntent,
  resetFillValueFixture,
} from "./fillValue.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindValueDetail,
  buildValueDetail,
  valueSchemeForUi,
} from "#control/LayerControl/ui/style/fillValue.js";

vi.mock("#control/LayerControl/ui/intent.js", () => ({
  INTENT: {
    FILL_VALUE: "fillValue",
    FILL_OPACITY: "fillOpacity",
    FILL_MODE: "fillStyleMode",
  },
  getIntent: (ui: unknown, id: unknown, key: string) => mockGetIntent(ui, id, key),
}));
vi.mock("#control/LayerControl/ui/style/pin.js", () => ({
  pinStyleOnHighlight: vi.fn(),
}));
vi.mock("#control/LayerControl/ui/style/dimensionRegistry.js", () => ({
  getDimension: () => ({
    write: (ui: unknown, id: unknown, patch: { opacity?: number }) => {
      if (patch.opacity !== undefined) intentValues.fillOpacity = patch.opacity;
    },
  }),
  defineDimension: (dim: unknown) => dim,
  listDimensions: () => [],
  registerDimension: () => undefined,
  resetIntentKeys: () => false,
  resolveIntent: () => undefined,
  writeIntentKeys: () => undefined,
}));

afterEach(() => {
  resetFillValueFixture();
});

describe("buildValueDetail opacity row", () => {
  it("appends an opacity row after the scheme row", () => {
    const ramp = makeRamp();
    const ui = makeUI(makeFeatureLayer([{ properties: { value: 5 } }]));
    const rows = buildValueDetail(ui, "overlay1", ["value"], ramp);
    // The opacity row is the last row, after the scheme row: field, scheme,
    // opacity for a category; field, classes, scheme, opacity for a numeric.
    const last = rows.at(-1)!;
    const label = last.querySelector(".foliplus-form-label") as HTMLElement;
    expect(label.textContent).toBe("style_fill_opacity");
    const input = last.querySelector(
      ".foliplus-style-fill-opacity-number",
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
  });

  it("commits through the live binder", () => {
    const ramp = makeRamp();
    const ui = makeUI(makeFeatureLayer([{ properties: { value: 5 } }]));
    const detail = buildValueDetail(ui, "overlay1", ["value"], ramp);
    const holder = document.createElement("div");
    for (const row of detail) holder.append(row);
    bindValueDetail(ui, "overlay1", holder);
    const input = holder.querySelector(
      ".foliplus-style-fill-opacity-number",
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    // The binder writes an opacity patch (never the mode): #953.
    input.value = "50";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(intentValues.fillOpacity).toBe(0.5);
    expect(intentValues.fillStyleMode).toBeUndefined();
  });
});

describe("valueSchemeForUi", () => {
  it("keeps a stored scheme the vocabulary offers (P2-1)", () => {
    expect(
      valueSchemeForUi({
        kind: "numeric",
        field: "x",
        method: "equal",
        classes: 3,
        scheme: "Viridis",
      }),
    ).toBe("Viridis");
    expect(
      valueSchemeForUi({
        kind: "category",
        field: "x",
        method: "equal",
        classes: 3,
        scheme: "Set3",
      }),
    ).toBe("Set3");
  });

  it("falls a sequential name back to the sequential default on a numeric record (P2-1)", () => {
    expect(
      valueSchemeForUi({
        kind: "numeric",
        field: "x",
        method: "equal",
        classes: 3,
        scheme: "Set3",
      }),
    ).toBe("Viridis");
  });

  it("falls a qualitative name back to the qualitative default on a category record (P2-1)", () => {
    expect(
      valueSchemeForUi({
        kind: "category",
        field: "x",
        method: "equal",
        classes: 3,
        scheme: "Viridis",
      }),
    ).toBe("Set3");
  });
});
