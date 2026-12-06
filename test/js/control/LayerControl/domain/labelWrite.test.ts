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
});
