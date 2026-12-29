// test/js/control/LayerControl/domain/labelWrite — direct coverage for the two guard gates that the controller behavior suite cannot reach.
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LabelConfig,
  type LayerRegistry,
  STYLE_ORIGIN,
} from "#core/layer/index.js";
import { createLabelWritePart } from "#control/LayerControl/domain/labelWrite.js";
import type { LabelManager } from "#control/LayerControl/label/index.js";
import type { LayerDimension } from "#control/LayerControl/type.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import * as registry from "#control/LayerControl/ui/style/registry.js";

describe("createLabelWritePart edge gates", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("refuses an empty delegated patch without calling styleApply", () => {
    const apply = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => null,
      registryOf: () =>
        ({ get: () => ({ styleApply: apply }) }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", {}, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses a missing label dimension through the nullish fallback", () => {
    // The normal control registry always carries DIM.LABEL. Mocking it absent
    // proves the write gate nullish fallback rather than only the gate-false
    // branch, which the surface-capability test exercises.
    vi.spyOn(registry, "getDimension").mockReturnValue(undefined);
    const setConfig = vi.fn();
    const part = createLabelWritePart({
      uiOf: () =>
        ({ saveState: vi.fn(), events: { publish: vi.fn() } }) as unknown as LayerUI,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerRegistry,
      labelOf: () =>
        ({
          getConfig: vi.fn(() => ({ is_shown: true })),
          setConfig,
          renderLabels: vi.fn(),
        }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: false }, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("stores only the six known label keys for a mixed patch", () => {
    // An unknown key next to a valid one must be dropped, not copied
    // into the stored record. The manager stores whole records, so the
    // assertion is on the exact record handed to setConfig.
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
      }),
    );
    const base = {
      is_shown: false,
      field: "",
      color: "#ffffff",
      size: 12,
      format: "auto",
      is_collision_avoided: true,
    };
    const setConfig = vi.fn();
    const part = createLabelWritePart({
      uiOf: () =>
        ({ saveState: vi.fn(), events: { publish: vi.fn() } }) as unknown as LayerUI,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerRegistry,
      labelOf: () =>
        ({
          getConfig: vi.fn(() => base),
          hasConfig: () => true,
          setConfig,
          renderLabels: vi.fn(),
        }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(
      part.setLabel(
        "x",
        asInvalidInput<Partial<LabelConfig>>({ is_shown: true, unknownKey: 1 }),
        STYLE_ORIGIN.PANEL,
      ),
    ).toBe(true);
    expect(setConfig).toHaveBeenCalledWith("x", { ...base, is_shown: true });
  });

  it("a delegated layer hands the patch to styleApply and never persists", () => {
    // styleApply is the component's one write hook; persisting here
    // would be invisible because the provider wins on read.
    const apply = vi.fn(() => true);
    const setConfig = vi.fn();
    const saveState = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ saveState }) as unknown as LayerUI,
      registryOf: () =>
        ({
          get: () => ({
            styleApply: apply,
            styleProvider: () => ({ labelShow: true }),
          }),
        }) as unknown as LayerRegistry,
      labelOf: () => ({ setConfig }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: false }, STYLE_ORIGIN.PANEL)).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: { is_shown: false } });
    expect(setConfig).not.toHaveBeenCalled();
    expect(saveState).not.toHaveBeenCalled();
  });

  it("announces exactly one style commit with the caller's origin", () => {
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({ gate: () => true }),
    );
    const publish = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ saveState: vi.fn(), events: { publish } }) as unknown as LayerUI,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerRegistry,
      labelOf: () =>
        ({
          getConfig: () => ({ is_shown: false }),
          hasConfig: () => true,
          setConfig: vi.fn(),
          renderLabels: vi.fn(),
        }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: true }, STYLE_ORIGIN.PANEL)).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
      { id: "x" },
      STYLE_ORIGIN.PANEL,
    );
  });

  it("keeps a delegated no-op silent", () => {
    const publish = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ events: { publish } }) as unknown as LayerUI,
      registryOf: () =>
        ({ get: () => ({ styleApply: () => false }) }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: true }, STYLE_ORIGIN.PROGRAMMATIC)).toBe(
      false,
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it("propagates a delegated throw without announcing", () => {
    const publish = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ events: { publish } }) as unknown as LayerUI,
      registryOf: () =>
        ({
          get: () => ({
            styleProvider: () => ({ labelShow: true }),
            styleApply: () => {
              throw new Error("style boom");
            },
          }),
        }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(() =>
      part.setLabel("x", { is_shown: false }, STYLE_ORIGIN.PROGRAMMATIC),
    ).toThrow("style boom");
    expect(publish).not.toHaveBeenCalled();
  });

  it("warns and refuses an owned write with no panel", () => {
    const warn = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => null,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn,
    });
    expect(part.setLabel("x", { is_shown: true }, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("refuses a delegated write with no panel", () => {
    const apply = vi.fn(() => true);
    const part = createLabelWritePart({
      uiOf: () => null,
      registryOf: () =>
        ({
          get: () => ({
            styleApply: apply,
            styleProvider: () => ({ labelShow: true }),
          }),
        }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: false }, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses an unregistered layer id before any owner runs", () => {
    const apply = vi.fn(() => true);
    const part = createLabelWritePart({
      uiOf: () =>
        ({ saveState: vi.fn(), events: { publish: vi.fn() } }) as unknown as LayerUI,
      registryOf: () => ({ get: () => undefined }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { is_shown: true }, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("treats an empty delegated patch on an attached panel as a no-op", () => {
    const apply = vi.fn(() => true);
    const part = createLabelWritePart({
      uiOf: () =>
        ({ saveState: vi.fn(), events: { publish: vi.fn() } }) as unknown as LayerUI,
      registryOf: () =>
        ({ get: () => ({ styleApply: apply }) }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", {}, STYLE_ORIGIN.PANEL)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses a delegated patch with no valid label field", () => {
    const apply = vi.fn(() => true);
    const part = createLabelWritePart({
      uiOf: () =>
        ({ saveState: vi.fn(), events: { publish: vi.fn() } }) as unknown as LayerUI,
      registryOf: () =>
        ({ get: () => ({ styleApply: apply }) }) as unknown as LayerRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(
      part.setLabel(
        "x",
        asInvalidInput<Partial<LabelConfig>>({ is_shown: "yes" }),
        STYLE_ORIGIN.PANEL,
      ),
    ).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });
});
