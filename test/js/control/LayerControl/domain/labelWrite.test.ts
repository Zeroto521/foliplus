// test/js/control/LayerControl/domain/labelWrite — direct coverage for the two guard gates that the controller behavior suite cannot reach.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerInfoRegistry } from "#core/layer/index.js";
import { createLabelWritePart } from "#control/LayerControl/domain/labelWrite.js";
import type { LabelManager } from "#control/LayerControl/label/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import * as registry from "#control/LayerControl/ui/style/registry.js";

describe("createLabelWritePart edge gates", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("refuses an empty delegated patch without calling styleApply", () => {
    const apply = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => null,
      registryOf: () =>
        ({ get: () => ({ styleApply: apply }) }) as unknown as LayerInfoRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", {})).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses a missing label dimension through the nullish fallback", () => {
    // The normal control registry always carries DIM.LABEL. Mocking it absent
    // proves the write gate nullish fallback rather than only the gate-false
    // branch, which the surface-capability test exercises.
    vi.spyOn(registry, "getDimension").mockReturnValue(undefined);
    const setConfig = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ saveState: vi.fn() }) as unknown as LayerUI,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerInfoRegistry,
      labelOf: () =>
        ({
          getConfig: vi.fn(() => ({ show: true })),
          setConfig,
          renderLabels: vi.fn(),
        }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { show: false })).toBe(false);
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("stores only the six known label keys for a mixed patch", () => {
    // D2 P3-A: an unknown key next to a valid one must be dropped, not copied
    // into the stored record. The manager stores whole records, so the
    // assertion is on the exact record handed to setConfig.
    vi.spyOn(registry, "getDimension").mockReturnValue({
      gate: () => true,
    } as never);
    const base = {
      show: false,
      field: "",
      color: "#ffffff",
      size: 12,
      format: "auto",
      collide: true,
    };
    const setConfig = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ saveState: vi.fn() }) as unknown as LayerUI,
      registryOf: () => ({ get: () => ({}) }) as unknown as LayerInfoRegistry,
      labelOf: () =>
        ({
          getConfig: vi.fn(() => base),
          setConfig,
          renderLabels: vi.fn(),
        }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { show: true, unknownKey: 1 } as never)).toBe(true);
    expect(setConfig).toHaveBeenCalledWith("x", { ...base, show: true });
  });

  it("a delegated layer hands the patch to styleApply and never persists", () => {
    // D2 P3-B: styleApply is the component's one write hook; persisting here
    // would be invisible because the provider wins on read.
    const apply = vi.fn();
    const setConfig = vi.fn();
    const saveState = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => ({ saveState }) as unknown as LayerUI,
      registryOf: () =>
        ({ get: () => ({ styleApply: apply }) }) as unknown as LayerInfoRegistry,
      labelOf: () => ({ setConfig }) as unknown as LabelManager,
      warn: vi.fn(),
    });
    expect(part.setLabel("x", { show: true })).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: { show: true } });
    expect(setConfig).not.toHaveBeenCalled();
    expect(saveState).not.toHaveBeenCalled();
  });
});
