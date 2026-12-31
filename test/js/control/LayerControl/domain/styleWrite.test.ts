// test/js/control/LayerControl/domain/styleWrite.test.ts
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  type LayerRegistry,
  type LayerStylePatch,
} from "#core/layer/index.js";
import { EVENT_ORIGIN } from "#core/event/index.js";
import type { createBorderWritePart } from "#control/LayerControl/domain/borderWrite.js";
import type { createLabelWritePart } from "#control/LayerControl/domain/labelWrite.js";
import { createStyleWritePart } from "#control/LayerControl/domain/styleWrite.js";
import type { StyleWritePlan } from "#control/LayerControl/type.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

const planOf = (
  status: StyleWritePlan["status"],
  commit: () => boolean = () => true,
  revert: () => void = () => {},
): StyleWritePlan => ({ status, commit, revert });

const setup = ({
  label = planOf("noop"),
  border = planOf("noop"),
  events,
  layer = {},
}: {
  label?: StyleWritePlan;
  border?: StyleWritePlan;
  events?: { publish: ReturnType<typeof vi.fn> };
  layer?: Record<string, unknown>;
} = {}) => {
  const publish = events?.publish;
  const ui = asDouble<LayerUI>(events ? { events: { publish } } : {});
  const labelPlan = vi.fn(() => label);
  const borderPlan = vi.fn(() => border);
  const part = createStyleWritePart({
    uiOf: () => ui,
    registryOf: () => asDouble<LayerRegistry>({ get: () => layer }),
    labelWrite: asDouble<ReturnType<typeof createLabelWritePart>>({
      plan: labelPlan,
    }),
    borderWrite: asDouble<ReturnType<typeof createBorderWritePart>>({
      plan: borderPlan,
    }),
  });
  return { part, publish, labelPlan, borderPlan };
};

describe("createStyleWritePart", () => {
  it("refuses an empty patch and an unknown domain before any owner", () => {
    const { part, labelPlan, borderPlan } = setup();
    expect(part.commit("x", {}, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(
      part.commit(
        "x",
        asInvalidInput<LayerStylePatch>({ ghost: {} }),
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(false);
    expect(labelPlan).not.toHaveBeenCalled();
    expect(borderPlan).not.toHaveBeenCalled();
  });

  it("refuses a non-object domain value", () => {
    const { part } = setup();
    expect(
      part.commit(
        "x",
        asInvalidInput<LayerStylePatch>({ label: "no" }),
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(false);
  });

  it("commits only the changed domain and announces once", () => {
    const publish = vi.fn();
    const labelCommit = vi.fn(() => true);
    const borderCommit = vi.fn(() => true);
    const { part } = setup({
      label: planOf("noop", labelCommit),
      border: planOf("changed", borderCommit),
      events: { publish },
    });
    expect(
      part.commit("x", { label: {}, border: { weight: 2 } }, EVENT_ORIGIN.PANEL),
    ).toBe(true);
    expect(labelCommit).not.toHaveBeenCalled();
    expect(borderCommit).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
      { id: "x" },
      EVENT_ORIGIN.PANEL,
    );
  });

  it("commits both changed domains and still announces once", () => {
    const publish = vi.fn();
    const labelCommit = vi.fn(() => true);
    const borderCommit = vi.fn(() => true);
    const { part } = setup({
      label: planOf("changed", labelCommit),
      border: planOf("changed", borderCommit),
      events: { publish },
    });
    expect(
      part.commit(
        "x",
        { label: { isShown: true }, border: { weight: 2 } },
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(true);
    expect(labelCommit).toHaveBeenCalledTimes(1);
    expect(borderCommit).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("reverts a landed label when the border owner throws", () => {
    const publish = vi.fn();
    const revert = vi.fn();
    const labelCommit = vi.fn(() => true);
    const { part } = setup({
      label: planOf("changed", labelCommit, revert),
      border: planOf("changed", () => {
        throw new Error("boom");
      }),
      events: { publish },
    });
    expect(() =>
      part.commit(
        "x",
        { label: { isShown: true }, border: { weight: 2 } },
        EVENT_ORIGIN.PANEL,
      ),
    ).toThrow("boom");
    expect(labelCommit).toHaveBeenCalledTimes(1);
    expect(revert).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("does not revert when no label landed before the border throw", () => {
    const revert = vi.fn();
    const { part } = setup({
      label: planOf("noop", () => false, revert),
      border: planOf("changed", () => {
        throw new Error("boom");
      }),
      events: { publish: vi.fn() },
    });
    expect(() =>
      part.commit("x", { label: {}, border: { weight: 2 } }, EVENT_ORIGIN.PANEL),
    ).toThrow("boom");
    expect(revert).not.toHaveBeenCalled();
  });

  it("returns false and announces nothing when every domain is a no-op", () => {
    const publish = vi.fn();
    const { part } = setup({
      label: planOf("noop"),
      border: planOf("noop"),
      events: { publish },
    });
    expect(part.commit("x", { label: {}, border: {} }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rejects the whole patch when one domain is invalid", () => {
    const labelCommit = vi.fn(() => true);
    const { part } = setup({
      label: planOf("changed", labelCommit),
      border: planOf("invalid"),
      events: { publish: vi.fn() },
    });
    expect(
      part.commit(
        "x",
        { label: { isShown: true }, border: { weight: 2 } },
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(false);
    expect(labelCommit).not.toHaveBeenCalled();
  });

  it("runs the owned commit without an event bus", () => {
    const labelCommit = vi.fn(() => true);
    const { part } = setup({ label: planOf("changed", labelCommit) });
    expect(part.commit("x", { label: { isShown: true } }, EVENT_ORIGIN.PANEL)).toBe(
      true,
    );
    expect(labelCommit).toHaveBeenCalledTimes(1);
  });

  it("makes one delegated call with the changed domains", () => {
    const publish = vi.fn();
    const apply = vi.fn(() => true);
    const { part } = setup({
      label: planOf("noop"),
      border: planOf("changed"),
      events: { publish },
      layer: { styleApply: apply },
    });
    expect(
      part.commit("x", { label: {}, border: { weight: 2 } }, EVENT_ORIGIN.PROGRAMMATIC),
    ).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: undefined, border: { weight: 2 } });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
      { id: "x" },
      EVENT_ORIGIN.PROGRAMMATIC,
    );
  });

  it("reports a delegated rejection without announcing", () => {
    const publish = vi.fn();
    const { part } = setup({
      border: planOf("changed"),
      events: { publish },
      layer: { styleApply: () => false },
    });
    expect(part.commit("x", { border: { weight: 2 } }, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("propagates a delegated throw without announcing", () => {
    const publish = vi.fn();
    const { part } = setup({
      border: planOf("changed"),
      events: { publish },
      layer: {
        styleApply: () => {
          throw new Error("style boom");
        },
      },
    });
    expect(() =>
      part.commit("x", { border: { weight: 2 } }, EVENT_ORIGIN.PANEL),
    ).toThrow("style boom");
    expect(publish).not.toHaveBeenCalled();
  });

  it("runs the delegated write directly when no event bus is attached", () => {
    const apply = vi.fn(() => true);
    const { part } = setup({
      border: planOf("changed"),
      layer: { styleApply: apply },
    });
    expect(part.commit("x", { border: { weight: 2 } }, EVENT_ORIGIN.PANEL)).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: undefined, border: { weight: 2 } });
  });

  it("still lands the border when the label owner reports no write", () => {
    const labelCommit = vi.fn(() => false);
    const borderCommit = vi.fn(() => true);
    const { part } = setup({
      label: planOf("changed", labelCommit),
      border: planOf("changed", borderCommit),
    });
    expect(
      part.commit(
        "x",
        { label: { isShown: true }, border: { weight: 2 } },
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(true);
    expect(labelCommit).toHaveBeenCalledTimes(1);
    expect(borderCommit).toHaveBeenCalledTimes(1);
  });

  it("keeps the label's successful write when the border owner reports no write", () => {
    const { part } = setup({
      label: planOf("changed", () => true),
      border: planOf("changed", () => false),
    });
    expect(
      part.commit(
        "x",
        { label: { isShown: true }, border: { weight: 2 } },
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(true);
  });
});
