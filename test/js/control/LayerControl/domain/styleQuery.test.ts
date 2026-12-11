// test/js/control/LayerControl/domain/styleQuery — direct coverage for the one style-snapshot part moved out of controller.ts.
import { initFixture } from "../ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerInfoRegistry } from "#core/layer/index.js";
import { createStyleQuery } from "#control/LayerControl/domain/styleQuery.js";
import type { LabelManager } from "#control/LayerControl/label/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

type Internals = {
  ui: LayerUI | null;
  layerRegistry: LayerInfoRegistry;
  label: LabelManager;
};

const partFor = (manager: unknown, warn = vi.fn()) => {
  const i = manager as Internals;
  return {
    warn,
    part: createStyleQuery({
      uiOf: () => i.ui,
      registryOf: () => i.layerRegistry,
      labelOf: () => i.label,
      warn,
    }),
  };
};

beforeEach(() => {
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
});

describe("createStyleQuery", () => {
  it("returns null before the panel is attached", () => {
    const part = createStyleQuery({
      uiOf: () => null,
      registryOf: () => ({}) as LayerInfoRegistry,
      labelOf: () => ({}) as LabelManager,
      warn: vi.fn(),
    });
    expect(part.snapshot("ghost")).toBeNull();
  });

  it("returns null for an id the registry does not hold", () => {
    const { manager } = initFixture();
    const i = manager as Internals;
    const part = createStyleQuery({
      uiOf: () => i.ui,
      registryOf: () => ({ get: () => undefined }) as unknown as LayerInfoRegistry,
      labelOf: () => i.label,
      warn: vi.fn(),
    });
    expect(part.snapshot("ghost")).toBeNull();
  });

  it("matches the controller's getStyle forwarding for a registered layer", () => {
    const leaf = Object.assign(Object.create((window.L.Path as any).prototype), {
      options: {},
      feature: { properties: {} },
      getElement: () => null,
    });
    const { manager } = initFixture({
      data: [{ id: "plain1", name: "Plain", role: "overlay", layer: leaf }],
    });
    const { part } = partFor(manager);
    const direct = part.snapshot("plain1");
    expect(direct).not.toBeNull();
    expect(direct).toEqual(manager.getStyle("plain1"));
  });

  it("routes a throwing delegated provider through the injected warn dep", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "throw1",
      name: "Throw",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => {
        throw new Error("provider boom");
      },
    } as any);
    const { part, warn } = partFor(manager);
    expect(part.snapshot("throw1")?.id).toBe("throw1");
    expect(warn).toHaveBeenCalledWith(
      'styleProvider threw for "throw1":',
      expect.any(Error),
    );
  });

  it("the delegated provider no longer supplies the label value", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "hm2",
      name: "Heatmap",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({
        labelShow: true,
        labelColor: "#abcdef",
        borderWeight: 3,
      }),
      styleApply: vi.fn(),
    } as any);
    const snap = manager.getStyle("hm2")!;
    // The label dimension has ONE owner: the core seam. A delegated provider
    // still owns its border keys and the component's own rendering, but its
    // label keys must not override the dimension's value or provenance.
    expect(snap.label?.show).toBe(false);
    expect(snap.label?.color).toBe("#ffffff");
    expect(snap.border?.weight).toBe(3);
  });
});
