// test/js/control/LayerControl/domain/orderCommand — direct coverage for the moved folder/order command part.
import { initFixture } from "../ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_TYPES, folderDocKey } from "#core/layer/index.js";
import { createOrderCommandsPart } from "#control/LayerControl/domain/orderCommand.js";

type Internals = {
  orderDoc: { nodes: Record<string, unknown> };
  layerRegistry: unknown;
  folderViewValue: unknown;
  applyCommand: (cmd: unknown) => void;
};

type Deps = Parameters<typeof createOrderCommandsPart>[0];

const depsFor = (manager: unknown, applySpy = vi.fn()): Deps => {
  const i = manager as Internals;
  return {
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
  };
};

const partFor = (
  manager: unknown,
  applySpy = vi.fn(),
  overrides: Partial<Deps> = {},
) => ({
  applySpy,
  part: createOrderCommandsPart({ ...depsFor(manager, applySpy), ...overrides }),
});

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

  it("returns false for unknown layers, self-drops and unknown rows", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager);
    expect(part.bringLayerToFront("ghost")).toBeUndefined();
    expect(part.reorderLayer("ghost", "overlay1")).toBe(false);
    expect(part.reorderLayer("overlay1", "overlay1")).toBe(false);
    expect(part.reorderLayer("overlay1", "ghost")).toBe(false);
    expect(part.moveLayerToFolder("ghost", "nope")).toBe(false);
    expect(part.moveLayerToRootAt("ghost", null)).toBe(false);
    expect(part.nodeRoleOf("ghost")).toBeNull();
    expect(part.stepRow("ghost", true)).toBe(false);
    expect(part.moveRow("ghost", true)).toBe(false);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it("refuses a cross-role drop before touching the doc", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager, vi.fn(), {
      canReorderBetween: () => false,
    });
    expect(part.reorderLayer("overlay1", "base1")).toBe(false);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it("steps folder rows and resolves a folder role from its first member", () => {
    const { manager } = initFixture();
    const { part } = partFor(manager);
    expect(part.createFolder("overlay", "Alpha")).toEqual({
      ok: true,
      key: "alpha",
    });
    expect(part.createFolder("overlay", "Beta")).toEqual({
      ok: true,
      key: "beta",
    });
    const alpha = folderDocKey("overlay", "alpha");
    const beta = folderDocKey("overlay", "beta");
    expect(part.nodeRoleOf(beta)).toBe("overlay");
    expect(part.moveLayerToFolder("overlay1", "alpha")).toBe(true);
    expect(part.nodeRoleOf(alpha)).toBe("overlay");
    expect(part.moveLayerToFolder("overlay1", "missing")).toBe(false);
    expect(part.stepRow(alpha, false)).toBe(true);
    expect(part.moveRow(alpha, true)).toBe(true);
  });

  it("reports a second commit failure and a broken panel sync, then throws the first", () => {
    const { manager } = initFixture();
    const first = new Error("price-order failed");
    const second = new Error("save-order failed");
    const sync = new Error("panel sync failed");
    const warn = vi.fn();
    const { part } = partFor(manager, vi.fn(), {
      enforceOrder: () => {
        throw first;
      },
      saveOrder: () => {
        throw second;
      },
      uiOf: () => ({}) as never,
      uiContainerOf: () => ({}) as never,
      beginOperation: () =>
        ({
          emit: vi.fn(),
          emitSuperseding: vi.fn(),
          throwIfFailed: () => {
            throw sync;
          },
        }) as never,
      warn,
    });
    expect(() => part.reorderLayer("overlay1", "base1")).toThrow(first);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("failed after an earlier error"),
      second,
    );
    expect(warn).toHaveBeenCalledWith(
      "reorder panel sync failed after a commit error",
      sync,
    );
  });

  it("returns the same no-op verdict as the controller forwarding for an unknown folder", () => {
    const { manager } = initFixture();
    const { part } = partFor(manager);
    expect(part.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
    expect(manager.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
  });
});
