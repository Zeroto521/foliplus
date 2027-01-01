// Tests for the shared option-row ARIA contract (ui/listbox/optionRow.ts).
import { describe, expect, it } from "vitest";
import {
  applyOptionRowA11y,
  applyTriggerA11y,
  nextOptionId,
  paintOptionRowContract,
  paintOptionRowSelected,
} from "#ui/listbox/optionRow.js";

describe("applyOptionRowA11y — the shared option-row ARIA contract", () => {
  it("paints role, tabindex and aria-selected on the row", () => {
    const el = document.createElement("div");
    applyOptionRowA11y({ element: el, isSelected: true });
    expect(el.getAttribute("role")).toBe("option");
    expect(el.getAttribute("tabindex")).toBe("-1");
    expect(el.getAttribute("aria-selected")).toBe("true");
  });

  it("reflects an unselected row as aria-selected=false", () => {
    const el = document.createElement("div");
    applyOptionRowA11y({ element: el, isSelected: false });
    expect(el.getAttribute("aria-selected")).toBe("false");
  });

  it("accepts an explicit role", () => {
    const el = document.createElement("li");
    applyOptionRowA11y({ element: el, isSelected: true, role: "menuitem" });
    expect(el.getAttribute("role")).toBe("menuitem");
  });

  it("sets the id only when the caller passes one", () => {
    const withId = document.createElement("div");
    applyOptionRowA11y({ element: withId, isSelected: true, id: "opt-1" });
    expect(withId.getAttribute("id")).toBe("opt-1");
    const withoutId = document.createElement("div");
    applyOptionRowA11y({ element: withoutId, isSelected: true });
    expect(withoutId.hasAttribute("id")).toBe(false);
  });

  it("leaves data-*, disabled and the selected class to the caller", () => {
    const el = document.createElement("button");
    applyOptionRowA11y({ element: el, isSelected: true });
    expect(el.hasAttribute("data-value")).toBe(false);
    expect(el.hasAttribute("data-scheme-name")).toBe(false);
    expect(el.hasAttribute("disabled")).toBe(false);
    expect(el.hasAttribute("aria-disabled")).toBe(false);
    expect(el.className).toBe("");
  });
});

describe("option-row paint helpers — one write path per attribute", () => {
  it("paints only role/tabindex/id from the shared contract", () => {
    const el = document.createElement("div");
    paintOptionRowContract({ element: el, role: "option", tabindex: 0, id: "opt-2" });
    expect(el.getAttribute("role")).toBe("option");
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute("id")).toBe("opt-2");
    expect(el.hasAttribute("aria-selected")).toBe(false);
  });

  it("flips only aria-selected without touching role/tabindex/id", () => {
    const el = document.createElement("div");
    paintOptionRowContract({ element: el, tabindex: -1, id: "opt-3" });
    paintOptionRowSelected(el, true);
    expect(el.getAttribute("aria-selected")).toBe("true");
    expect(el.getAttribute("role")).toBe("option");
    expect(el.getAttribute("tabindex")).toBe("-1");
    expect(el.getAttribute("id")).toBe("opt-3");
    paintOptionRowSelected(el, false);
    expect(el.getAttribute("aria-selected")).toBe("false");
  });
});

describe("applyTriggerA11y — the shared combobox-trigger ARIA contract", () => {
  it("paints the four trigger attributes from one list id", () => {
    const el = document.createElement("button");
    applyTriggerA11y({ element: el, listId: "list-7", isExpanded: false });
    expect(el.getAttribute("aria-haspopup")).toBe("listbox");
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(el.getAttribute("aria-controls")).toBe("list-7");
    expect(el.getAttribute("aria-owns")).toBe("list-7");
  });

  it("flips only aria-expanded on an open trigger", () => {
    const el = document.createElement("button");
    applyTriggerA11y({ element: el, listId: "list-7", isExpanded: true });
    expect(el.getAttribute("aria-expanded")).toBe("true");
    expect(el.getAttribute("aria-controls")).toBe("list-7");
    expect(el.getAttribute("aria-owns")).toBe("list-7");
  });

  it("skips controls/owns when no list id is given, leaving other attributes alone", () => {
    const el = document.createElement("button");
    el.setAttribute("aria-label", "Scheme");
    applyTriggerA11y({ element: el, isExpanded: false });
    expect(el.getAttribute("aria-haspopup")).toBe("listbox");
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(el.hasAttribute("aria-controls")).toBe(false);
    expect(el.hasAttribute("aria-owns")).toBe(false);
    expect(el.getAttribute("aria-label")).toBe("Scheme");
  });
});
describe("nextOptionId — the single option-row id source", () => {
  it("mints distinct ids under the caller's prefix", () => {
    const a = nextOptionId("listbox-row");
    const b = nextOptionId("listbox-row");
    const c = nextOptionId("search-result");
    expect(a).toMatch(/^foliplus-listbox-row-\d+$/);
    expect(b).toMatch(/^foliplus-listbox-row-\d+$/);
    expect(a).not.toBe(b);
    expect(c).toMatch(/^foliplus-search-result-\d+$/);
  });
});
