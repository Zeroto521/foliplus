// test/js/control/LayerControl/domain/borderWrite.test.ts
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT_ORIGIN } from "#core/event/index.js";
import type { LayerRegistry } from "#core/layer/index.js";
import { createBorderWritePart } from "#control/LayerControl/domain/borderWrite.js";
import type { LayerDimension } from "#control/LayerControl/type.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import * as registry from "#control/LayerControl/ui/style/dimensionRegistry.js";

const OWNER = {
  styleProvider: () => ({ borderColor: "#111111", borderWeight: 1 }),
  styleApply: vi.fn(() => true),
};

const uiOf = (publish = vi.fn()) => asDouble<LayerUI>({ events: { publish } });

describe("createBorderWritePart", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("refuses an unregistered id", () => {
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => undefined }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 1 }, EVENT_ORIGIN.PANEL)).toBe(false);
  });

  it("commits a delegated change once with the caller origin", () => {
    const publish = vi.fn();
    const apply = vi.fn(() => true);
    const part = createBorderWritePart({
      uiOf: () => uiOf(publish),
      registryOf: () =>
        asDouble<LayerRegistry>({ get: () => ({ ...OWNER, styleApply: apply }) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 2 }, EVENT_ORIGIN.PANEL)).toBe(true);
    expect(apply).toHaveBeenCalledWith({ border: { weight: 2 } });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
      { id: "x" },
      EVENT_ORIGIN.PANEL,
    );
  });

  it("keeps a delegated no-op silent", () => {
    const publish = vi.fn();
    const apply = vi.fn(() => true);
    const part = createBorderWritePart({
      uiOf: () => uiOf(publish),
      registryOf: () =>
        asDouble<LayerRegistry>({
          get: () => ({
            ...OWNER,
            styleApply: apply,
            styleProvider: () => ({ borderWeight: 2 }),
          }),
        }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 2 }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("warns and refuses an owned write before attach", () => {
    const warn = vi.fn();
    const part = createBorderWritePart({
      uiOf: () => null,
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn,
    });
    expect(part.commit("x", { weight: 1 }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it("routes an owned change through the dimension with its context", () => {
    const write = vi.fn();
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
        value: () => ({ color: "#000000", weight: 1 }),
        write,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 3 }, EVENT_ORIGIN.PROGRAMMATIC)).toBe(true);
    expect(write).toHaveBeenCalledWith(
      expect.anything(),
      "x",
      { weight: 3 },
      { origin: EVENT_ORIGIN.PROGRAMMATIC, announce: true },
    );
  });

  it("keeps an owned no-op silent", () => {
    const write = vi.fn();
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
        value: () => ({ weight: 3 }),
        write,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 3 }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("reports the tri-state plan and honours the announce hint", () => {
    const write = vi.fn();
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
        value: () => ({ weight: 1 }),
        write,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    const plan = part.plan("x", { weight: 4 }, EVENT_ORIGIN.PANEL, false);
    expect(plan?.status).toBe("changed");
    plan!.commit();
    expect(write).toHaveBeenCalledWith(
      expect.anything(),
      "x",
      { weight: 4 },
      {
        origin: EVENT_ORIGIN.PANEL,
        announce: false,
      },
    );
    expect(part.plan("x", {}, EVENT_ORIGIN.PANEL, true)?.status).toBe("noop");
    expect(
      part.plan(
        "x",
        { weight: asInvalidInput<number>("wide") },
        EVENT_ORIGIN.PANEL,
        true,
      )?.status,
    ).toBe("invalid");
  });

  it("accepts the full delegated vocabulary when the component has no provider", () => {
    // No provider means nothing was declared to narrow against: the patch is
    // committed instead of being refused as an unknown capability.
    const publish = vi.fn();
    const apply = vi.fn(() => true);
    const part = createBorderWritePart({
      uiOf: () => uiOf(publish),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({ styleApply: apply }) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 2 }, EVENT_ORIGIN.PANEL)).toBe(true);
    expect(apply).toHaveBeenCalledWith({ border: { weight: 2 } });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("refuses an owned write when the dimension has no write slot", () => {
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 1 }, EVENT_ORIGIN.PANEL)).toBe(false);
  });

  it("refuses an owned write when the dimension gate rejects the layer", () => {
    const write = vi.fn();
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => false,
        write,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 1 }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("compares against an empty border when the dimension has no current value", () => {
    const write = vi.fn();
    vi.spyOn(registry, "getDimension").mockReturnValue(
      asDouble<LayerDimension<unknown>>({
        gate: () => true,
        value: () => undefined,
        write,
      }),
    );
    const part = createBorderWritePart({
      uiOf: () => uiOf(),
      registryOf: () => asDouble<LayerRegistry>({ get: () => ({}) }),
      warn: vi.fn(),
    });
    expect(part.commit("x", { weight: 3 }, EVENT_ORIGIN.PANEL)).toBe(true);
    expect(write).toHaveBeenCalledWith(
      expect.anything(),
      "x",
      { weight: 3 },
      { origin: EVENT_ORIGIN.PANEL, announce: true },
    );
  });
});
