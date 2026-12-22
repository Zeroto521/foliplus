import { describe, expect, it, vi } from "vitest";
import { finishPanelReset, firstUsableControl, syncPanelAction } from "#ui/index.js";

const focusTarget = (focus: () => void): HTMLElement =>
  ({ focus }) as unknown as HTMLElement;

describe("finishPanelReset", () => {
  it("refreshes and focuses even when a restore step throws", () => {
    const order: string[] = [];
    const onError = vi.fn();

    finishPanelReset({
      restore: [
        () => order.push("fill"),
        () => {
          throw new Error("boom");
        },
        () => order.push("label"),
      ],
      close: vi.fn(),
      refresh: () => order.push("refresh"),
      focus: focusTarget(() => order.push("focus")),
      onError,
    });

    // The failing dimension is skipped, but the reset still finishes: the
    // remaining dimensions, the refresh and the focus all ran.
    expect(order).toEqual(["fill", "label", "refresh", "focus"]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("keeps the panel open and focuses the trigger", () => {
    const close = vi.fn();
    const focus = vi.fn();
    finishPanelReset({ restore: () => {}, close, focus: focusTarget(focus) });

    expect(close).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("leaves the close path untouched when no focus target exists", () => {
    const close = vi.fn();
    finishPanelReset({ restore: () => {}, close });

    expect(close).not.toHaveBeenCalled();
  });

  it("refreshes the open panel before focusing", () => {
    const order: string[] = [];
    finishPanelReset({
      restore: () => order.push("restore"),
      close: vi.fn(),
      refresh: () => order.push("refresh"),
      focus: focusTarget(() => order.push("focus")),
    });

    expect(order).toEqual(["restore", "refresh", "focus"]);
  });

  it("resolves a focus target when the trigger is gone", () => {
    const close = vi.fn();
    const focus = vi.fn();
    finishPanelReset({
      restore: () => {},
      close,
      focus: () => focusTarget(focus),
    });

    expect(close).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("tolerates a resolver that finds no target", () => {
    const close = vi.fn();
    expect(() =>
      finishPanelReset({ restore: () => {}, close, focus: () => null }),
    ).not.toThrow();
    expect(close).not.toHaveBeenCalled();
  });

  it("reports a failed step through the shared [panelReset] channel when no hook is given", () => {
    // finishPanelReset's default onError is the only diagnostic a caller that
    // forgot its own hook gets; the prefix names the shared panel-reset module
    // rather than a generic "reset" that could be any panel's.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      finishPanelReset({
        restore: [
          () => {
            throw new Error("boom");
          },
        ],
        close: vi.fn(),
      });
      expect(warn).toHaveBeenCalledWith(
        "[panelReset] reset step 0 failed — the remaining steps still ran",
        expect.any(Error),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("syncPanelAction", () => {
  it("writes disabled, aria and title, then skips an unchanged repaint", () => {
    const button = document.createElement("button");
    syncPanelAction(button, {
      disabled: true,
      enabledTitle: "Reset",
      disabledTitle: "Nothing to reset",
    });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.title).toBe("Nothing to reset");

    const setAttribute = vi.spyOn(button, "setAttribute");
    syncPanelAction(button, {
      disabled: true,
      enabledTitle: "Reset",
      disabledTitle: "Nothing to reset",
    });
    expect(setAttribute).not.toHaveBeenCalled();
    setAttribute.mockRestore();

    syncPanelAction(button, {
      disabled: false,
      enabledTitle: "Reset",
      disabledTitle: "Nothing to reset",
    });
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(button.title).toBe("Reset");
  });
});

describe("firstUsableControl", () => {
  it("skips a disabled trigger and returns the next usable control", () => {
    document.body.innerHTML =
      '<button id="dead" disabled>Reset</button><button id="next">Next</button>';

    expect(firstUsableControl(document.body)?.id).toBe("next");
  });

  it("returns null when every control is disabled", () => {
    document.body.innerHTML = "<button disabled>Reset</button>";

    expect(firstUsableControl(document.body)).toBeNull();
  });
});
