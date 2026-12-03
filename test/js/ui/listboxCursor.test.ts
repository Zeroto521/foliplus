// test/js/ui/listboxCursor — the engine-internal cursor mechanics.
import { afterEach, describe, expect, it } from "vitest";
import {
  enabledFrom,
  focusEdge,
  focusOption,
  focusedIndex,
  isEnabled,
  itemDisabled,
  stepFocus,
} from "#ui/listboxCursor.js";

const makeState = (
  disabled: boolean[],
  activedescendant: "trigger" | "none" = "trigger",
) => {
  const trigger = document.createElement("div");
  const rowEls = disabled.map((_, i) => {
    const row = document.createElement("div");
    row.id = `row-${i}`;
    row.tabIndex = -1;
    document.body.append(row);
    return row;
  });
  document.body.append(trigger);
  return {
    trigger,
    rowEls,
    spec: {
      items: () => disabled.map(d => ({ value: "", label: "", disabled: d })),
      shape: { activedescendant },
    },
  };
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("listbox cursor mechanics", () => {
  it("reads disabled state once", () => {
    expect(itemDisabled(undefined)).toBe(false);
    expect(itemDisabled({ disabled: true })).toBe(true);
    const state = makeState([true, false]);
    expect(isEnabled(state, 0)).toBe(false);
    expect(isEnabled(state, 1)).toBe(true);
  });

  it("finds the first enabled row with wrapping and reports all-disabled", () => {
    const state = makeState([true, false, true]);
    expect(enabledFrom(state, 0, 1)).toBe(1);
    expect(enabledFrom(state, 2, 1)).toBe(1);
    expect(enabledFrom(makeState([true, true]), 0, 1)).toBe(-1);
  });

  it("publishes aria-activedescendant only for the trigger shape", () => {
    const triggerShape = makeState([false, false], "trigger");
    focusOption(triggerShape, 1);
    expect(triggerShape.trigger.getAttribute("aria-activedescendant")).toBe("row-1");
    expect(focusedIndex(triggerShape)).toBe(1);
    const plain = makeState([false, false], "none");
    focusOption(plain, 0);
    expect(plain.trigger.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("steps around disabled rows with -1 as the trigger-side origin", () => {
    const state = makeState([false, true, false]);
    stepFocus(state, 1);
    expect(focusedIndex(state)).toBe(0);
    stepFocus(state, 1);
    expect(focusedIndex(state)).toBe(2);
    stepFocus(state, 1);
    expect(focusedIndex(state)).toBe(0);
  });

  it("falls back to the edge row that can actually be picked", () => {
    const state = makeState([true, false, true]);
    focusEdge(state, "start");
    expect(focusedIndex(state)).toBe(1);
    focusEdge(state, "end");
    expect(focusedIndex(state)).toBe(1);
  });

  it("keeps focus on the trigger when every row is disabled", () => {
    const state = makeState([true, true]);
    focusEdge(state, "start");
    stepFocus(state, 1);
    expect(focusedIndex(state)).toBe(-1);
  });
});
