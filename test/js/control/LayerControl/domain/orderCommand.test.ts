// test/js/control/LayerControl/domain/orderCommand — direct coverage for the moved folder/order command part.
import { initFixture } from "../ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_TYPES } from "#core/layer/index.js";
import { createOrderCommandsPart } from "#control/LayerControl/domain/orderCommand.js";

type Internals = {
  orderDoc: { nodes: Record<string, unknown> };
  layerRegistry: unknown;
  folderViewValue: unknown;
  applyCommand: (cmd: unknown) => void;
};

const partFor = (manager: unknown, applySpy = vi.fn()) => {
  const i = manager as Internals;
  return {
    applySpy,
    part: createOrderCommandsPart({
      docOf: () => i.orderDoc as never,
      registryOf: () => i.layerRegistry as never,
      folderViewOf: () => i.folderViewValue as never,
      uiOf: () => null,
      uiContainerOf: () => null,
      apply: cmd => {
        applySpy(cmd);
        i.applyCommand(cmd);
      },
      enforceOrder: () => {},
      saveOrder: () => {},
      beginOperation: () =>
        ({ emit: vi.fn(), emitSuperseding: vi.fn(), throwIfFailed: vi.fn() }) as never,
      emitLayerChange: () => {},
      isRetired: () => false,
      canReorderBetween: () => true,
      warn: vi.fn(),
    }),
  };
};

beforeEach(() => {
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
});

describe("createOrderCommandsPart", () => {
  it("refuses blank folder names and duplicates without a second doc write", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager);
    expect(part.createFolder("overlay", "  ")).toEqual({ ok: false, reason: "blank" });
    expect(applySpy).not.toHaveBeenCalled();
    expect(part.createFolder("overlay", "Ops")).toEqual({ ok: true, key: "ops" });
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy.mock.calls[0][0]).toMatchObject({
      type: COMMAND_TYPES.CREATE_FOLDER,
    });
    expect(part.createFolder("overlay", "Ops")).toEqual({
      ok: false,
      reason: "duplicate",
    });
    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  it("returns the same no-op verdict as the controller forwarding for an unknown folder", () => {
    const { manager } = initFixture();
    const { part } = partFor(manager);
    expect(part.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
    expect(manager.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
  });
});
