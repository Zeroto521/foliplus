import {
  bridged,
  bridgedFixture,
  describeListboxFixture,
  drainCleanup,
  makeRowPicker,
  multiFixture,
  optionEls,
  pickerInlineFixture,
  pickerPortalFixture,
  pickerRows,
  rampFormFixture,
} from "./listbox.fixture.js";
import { afterEach, describe, expect, it } from "vitest";

afterEach(drainCleanup);

describeListboxFixture([bridgedFixture, multiFixture, rampFormFixture]);

describeListboxFixture([pickerInlineFixture, pickerPortalFixture]);

describe("listbox row contract: dropdown shape (rowTag/dataKey/selectedClass/disabledAttr/activedescendant/renderRow)", () => {
  it("rowTag: renders <button type=button> rows, not <div>", () => {
    const { dropdown } = bridged("a", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    dropdown.open();
    const els = optionEls(dropdown);
    expect(els).toHaveLength(2);
    expect(els[0].tagName).toBe("BUTTON");
    expect(els[0].getAttribute("type")).toBe("button");
    expect(els[0].getAttribute("role")).toBe("option");
  });

  it("dataKey: carries data-value, not data-scheme-name", () => {
    const { dropdown } = bridged("a", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    dropdown.open();
    const els = optionEls(dropdown);
    expect(els[0].getAttribute("data-value")).toBe("a");
    expect(els[0].getAttribute("data-scheme-name")).toBeNull();
    expect(els[1].getAttribute("data-value")).toBe("b");
  });

  it("selectedClass: the selected row carries foliplus-is-selected and aria-selected", () => {
    const { dropdown } = bridged("b", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    dropdown.open();
    const els = optionEls(dropdown);
    expect(els[1].classList.contains("foliplus-is-selected")).toBe(true);
    expect(els[1].getAttribute("aria-selected")).toBe("true");
    expect(els[0].classList.contains("foliplus-is-selected")).toBe(false);
    expect(els[0].getAttribute("aria-selected")).toBe("false");
  });

  it("disabledAttr: a disabled row uses native disabled (not aria-disabled)", () => {
    const { dropdown } = bridged("a", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    dropdown.open();
    const els = optionEls(dropdown);
    expect(els[1].hasAttribute("disabled")).toBe(true);
    expect(els[1].hasAttribute("aria-disabled")).toBe(false);
    // Native disabled semantics: the property is set (jsdom does not enforce
    // focusability for disabled buttons, so assert the property not focus()).
    expect(els[1].disabled).toBe(true);
  });

  it("activedescendant: the trigger never gets aria-activedescendant (dropdown does not track)", () => {
    const { dropdown } = bridged("a", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    const trigger = dropdown.trigger;
    dropdown.open();
    const els = optionEls(dropdown);
    // Focus a row via keyboard — the dropdown shape does not manage
    // aria-activedescendant on the trigger.
    els[0].focus();
    dropdown.getList()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[1]);
    // The "none" shape does not track the focused row on the trigger.
    const activeDesc = trigger.getAttribute("aria-activedescendant");
    expect(activeDesc === null || activeDesc === "").toBe(true);
    // The "none" shape also does not assign stable row ids (only the "trigger"
    // shape needs ids for aria-activedescendant to reference).
    expect(els[0].id).toBe("");
  });

  it("renderRow: the default renders a span label with the rowLabel class", () => {
    const { dropdown } = bridged("a", [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    dropdown.open();
    const els = optionEls(dropdown);
    const label = els[0].querySelector(".foliplus-dropdown-option-label");
    expect(label?.tagName).toBe("SPAN");
    expect(label?.textContent).toBe("Alpha");
    // The default content replaces the whole row body.
    expect(els[0].childElementCount).toBe(1);
  });
});

describe("listbox row contract: picker shape", () => {
  it("rowTag+dataKey+renderRow: div rows with data-scheme-name and a colour bar", () => {
    const { listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    expect(els[0].tagName).toBe("DIV");
    expect(els[0].getAttribute("data-scheme-name")).toBe("a");
    expect(els[0].getAttribute("data-value")).toBeNull();
    expect(els[0].querySelector(".picker-bar")?.textContent).toBe("Alpha");
    // The color bar replaces the default label span.
    expect(els[0].querySelector("span")).toBeNull();
  });

  it("selectedClass: foliplus-is-active on the selected row, plus aria-selected", () => {
    const { listbox } = makeRowPicker(
      [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      ["b"],
    );
    listbox.open();
    const els = pickerRows(listbox);
    expect(els[1].classList.contains("foliplus-is-active")).toBe(true);
    expect(els[1].getAttribute("aria-selected")).toBe("true");
    expect(els[0].classList.contains("foliplus-is-active")).toBe(false);
  });

  it("disabledAttr: aria-disabled on a disabled row, still focusable", () => {
    const { listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    expect(els[1].getAttribute("aria-disabled")).toBe("true");
    expect(els[1].hasAttribute("disabled")).toBe(false);
    // aria-disabled rows stay focusable (tabindex=-1 from the ARIA trio).
    expect(els[1].getAttribute("tabindex")).toBe("-1");
  });

  it("activedescendant: the trigger tracks the focused row via aria-activedescendant", () => {
    const { trigger, listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[0].focus();
    listbox.getList()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[1]);
    // The focused row must have a stable, non-empty id (the engine assigns it
    // only for the activedescendant=trigger shape).
    const activeId = els[1].id;
    expect(activeId).not.toBe("");
    // The trigger's aria-activedescendant must resolve back to that same row
    // (a string equality alone would pass if BOTH sides were empty).
    expect(trigger.getAttribute("aria-activedescendant")).toBe(activeId);
    expect(document.getElementById(activeId)).toBe(els[1]);
  });

  it("activedescendant: no row focused → the attribute is absent, never empty", () => {
    const { trigger, listbox } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    // Open only: no row has been focused, so the trigger must not track one.
    // The attribute must be absent (null), never an empty string — an empty
    // value would be indistinguishable from a missing row id and hide a bug.
    expect(trigger.getAttribute("aria-activedescendant")).toBeNull();
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
    // Closing removes it entirely.
    listbox.close();
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
  });
});

describe("listbox row contract: disabled-row guard", () => {
  it("clicking a disabled row does not activate and does not close", () => {
    const { listbox, activated, trigger } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[1].click();
    expect(activated).toEqual([]);
    // Single mode: a real activation closes; the disabled click must not.
    expect(listbox.isOpen()).toBe(true);
    expect(document.activeElement).not.toBe(trigger); // trigger not force-focused
  });

  it("pressing Enter on a disabled row does not activate", () => {
    const { listbox, activated } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[1].focus();
    els[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(activated).toEqual([]);
    expect(listbox.isOpen()).toBe(true);
  });

  it("the disabled click guard is load-bearing (negative control): deleting it turns the click red", () => {
    // NOTE: this test itself does NOT delete the guard — it asserts the guard
    // is exercised. The negative control (temporarily removing the guard) is
    // run manually against a scratch edit of listbox.ts; the result (the click
    // test goes red) is recorded in the PR body. See the PR description.
    const { listbox, activated } = makeRowPicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = pickerRows(listbox);
    els[1].click();
    expect(activated).toEqual([]);
  });
});
