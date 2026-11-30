import {
  drainCleanup,
  makeRowPicker,
  mockOverlay,
  pickerRows,
} from "./listbox.fixture.js";
import { afterEach, describe, expect, it } from "vitest";

afterEach(drainCleanup);

describe("listbox row contract: keyboard + focus restore", () => {
  it("closing restores focus to the trigger (single-mode activate)", () => {
    const { trigger, listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    trigger.focus();
    listbox.open();
    const els = pickerRows(listbox);
    els[1].focus();
    els[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(listbox.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("Escape closes and restores focus to the trigger", () => {
    const { trigger, listbox } = makeRowPicker(
      [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      [],
      { register: mockOverlay().overlay.register, id: "x", rank: 1 },
    );
    trigger.focus();
    listbox.open();
    pickerRows(listbox)[0].focus();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(listbox.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("Tab closes and hands focus back to the trigger for browser Tab movement", () => {
    const { trigger, listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    trigger.focus();
    listbox.open();
    pickerRows(listbox)[0].focus();
    listbox
      .getList()
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
      );
    expect(listbox.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("PageUp/PageDown fall through (deliberately not implemented — no crash, no focus move)", () => {
    const { listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[1].focus();
    listbox.getList()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "PageDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    // The engine does not page; focus stays where it was (no preventDefault,
    // so the browser default page-scroll would move it — jsdom has no scroll).
    expect(document.activeElement).toBe(els[1]);
  });

  it("type-ahead falls through (deliberately not implemented — no jump)", () => {
    const { listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[0].focus();
    listbox
      .getList()
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "g", bubbles: true, cancelable: true }),
      );
    // No type-ahead: typing "g" does not jump to Gamma.
    expect(document.activeElement).toBe(els[0]);
  });
});
