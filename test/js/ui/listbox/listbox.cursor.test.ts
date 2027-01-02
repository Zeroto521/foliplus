import { asInvalidInput } from "#test/fixture.js";
import {
  dispose,
  drainCleanup,
  makePicker,
  rows,
  stubOverlay,
} from "./listbox.fixture.js";
import { afterEach, describe, expect, it } from "vitest";
import { createListbox } from "#ui/index.js";

afterEach(drainCleanup);

describe("listbox engine: picker shape", () => {
  it("builds div rows with data-scheme-name and a colour bar", () => {
    const { listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const els = rows(listbox);
    expect(els).toHaveLength(2);
    expect(els[0].tagName).toBe("DIV");
    expect(els[0].getAttribute("data-scheme-name")).toBe("a");
    expect(els[0].querySelector(".picker-bar")?.textContent).toBe("Alpha");
    expect(els[0].getAttribute("role")).toBe("option");
  });

  it("marks the active row with foliplus-is-active and aria-selected", () => {
    const { listbox } = makePicker(
      [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      ["b"],
    );
    listbox.open();
    const els = rows(listbox);
    expect(els[1].classList.contains("foliplus-is-active")).toBe(true);
    expect(els[1].getAttribute("aria-selected")).toBe("true");
    expect(els[0].classList.contains("foliplus-is-active")).toBe(false);
  });

  it("sets aria-disabled on a disabled row and keeps it focusable", () => {
    const { listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = rows(listbox);
    // aria-disabled (not native disabled): the row is still in the tab order.
    expect(els[1].getAttribute("aria-disabled")).toBe("true");
    expect(els[1].hasAttribute("disabled")).toBe(false);
    expect(els[1].getAttribute("tabindex")).toBe("-1");
  });

  it("tracks the focused row on the trigger via aria-activedescendant", () => {
    const { trigger, listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const els = rows(listbox);
    // focusOption (via ArrowDown) sets the trigger's aria-activedescendant to the focused row id.
    els[0].focus();
    listbox.getList()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[1]);
    expect(trigger.getAttribute("aria-activedescendant")).toBe(els[1].id);
  });

  it("skips a disabled row on ArrowDown and lands on the next enabled one", () => {
    const { trigger, listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
      { value: "c", label: "Gamma" },
    ]);
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    // Open + focus first enabled row (a). ArrowDown from a skips b.
    const els = rows(listbox);
    expect(document.activeElement).toBe(els[0]);
    els[0].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[2]);
  });

  it("Home lands on the first enabled row and End on the last", () => {
    const { listbox } = makePicker([
      { value: "a", label: "Alpha", isDisabled: true },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
      { value: "d", label: "Delta", isDisabled: true },
    ]);
    listbox.open();
    const els = rows(listbox);
    els[1].focus();
    els[1].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Home",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[1]);
    els[1].dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "End",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(els[2]);
  });

  it("activating a row fires onRowActivate and closes (single mode)", () => {
    const { trigger, listbox, activated } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const els = rows(listbox);
    els[0].click();
    expect(activated).toEqual([0]);
    expect(listbox.isOpen()).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("calling open() again is idempotent (no duplicate rows)", () => {
    const { listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    listbox.open();
    expect(rows(listbox)).toHaveLength(2);
  });

  it("toggle() opens then closes", () => {
    const { trigger, listbox } = makePicker([{ value: "a", label: "Alpha" }]);
    listbox.toggle();
    expect(listbox.isOpen()).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    listbox.toggle();
    expect(listbox.isOpen()).toBe(false);
  });

  it("does not activate a disabled row on click (aria-disabled guard)", () => {
    const { listbox, activated } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = rows(listbox);
    els[1].click();
    expect(activated).toEqual([]);
    // The list stays open (nothing was picked).
    expect(listbox.isOpen()).toBe(true);
  });

  it("Enter on a disabled focused row does not activate", () => {
    const { listbox, activated } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", isDisabled: true },
    ]);
    listbox.open();
    const els = rows(listbox);
    els[1].focus();
    listbox.getList()?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(activated).toEqual([]);
    expect(listbox.isOpen()).toBe(true);
  });

  it("is a no-op after destroy() (all methods safe)", () => {
    const { trigger, listbox } = makePicker([{ value: "a", label: "Alpha" }]);
    listbox.open();
    listbox.destroy();
    // After destroy, the public methods must not throw or re-open.
    expect(() => {
      listbox.open();
      listbox.close();
      listbox.toggle();
      listbox.refresh();
    }).not.toThrow();
    expect(listbox.isOpen()).toBe(false);
    expect(listbox.getList()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // The trigger is inert after destroy: a click must not re-open anything.
    trigger.click();
    expect(listbox.isOpen()).toBe(false);
  });

  it("Home/End on the trigger while open moves focus to the edge rows", () => {
    const { trigger, listbox } = makePicker([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
    ]);
    listbox.open();
    const els = rows(listbox);
    els[1].focus();
    // Home on the trigger jumps to the first row.
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(els[0]);
    // End on the trigger jumps to the last row.
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(els[2]);
  });
});

describe("listbox engine: bare shape and edge states", () => {
  // A minimal engine with a bare shape (button rows, no rowLabel class, no renderRow).
  const makeBare = (
    items: readonly {
      value: string;
      label: string;
      isDisabled?: boolean;
      title?: string;
    }[],
    opts: {
      isMultiple?: boolean;
      selected?: readonly string[];
      triggerParent?: "attached" | "detached";
      dismiss?: {
        register: (e: {
          id: string;
          isOpen(): boolean;
          close(opts: { restoreFocus: boolean }): void | boolean;
          panels(): Element[];
          dismissOn: "mousedown" | "click";
          pressPriority: number;
          escapeRank?: number;
        }) => () => void;
        id: string;
        rank: number;
      };
    } = {},
  ) => {
    const trigger = document.createElement("button");
    trigger.className = "bare-trigger";
    trigger.type = "button";
    let cell: HTMLElement | null = null;
    if (opts.triggerParent !== "detached") {
      cell = document.createElement("div");
      cell.className = "bare-cell";
      cell.appendChild(trigger);
      document.body.appendChild(cell);
    }
    const activated: number[] = [];
    const surfaceCbs: (() => void)[] = [];
    const listbox = createListbox({
      trigger,
      items: () => items,
      selected: () => opts.selected ?? [],
      isMultiple: opts.isMultiple ?? false,
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "bare-is-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "bare-list",
        row: "bare-row",
        portal: "bare-portal",
        up: "bare-up",
        open: "bare-open",
      },
      surface: {
        onSurfaceChange: cb => {
          surfaceCbs.push(cb);
          return () => {};
        },
      },
      dismiss: opts.dismiss ?? stubOverlay(),
      onRowActivate: index => {
        activated.push(index);
      },
    });
    dispose.push(() => listbox.destroy());
    return { trigger, cell, listbox, activated, surfaceCbs };
  };

  it("renders a default span label without a rowLabel class", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    listbox.open();
    const row = listbox.getList()?.querySelector(".bare-row") as HTMLElement;
    const span = row.querySelector("span");
    expect(span).not.toBeNull();
    expect(span?.textContent).toBe("Alpha");
    expect(span?.className).toBe("");
  });

  it("open() on a detached trigger still mounts on body without crashing", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }], {
      triggerParent: "detached",
    });
    expect(() => listbox.open()).not.toThrow();
    expect(listbox.isOpen()).toBe(true);
    // The list is portalled out to body (the only host available).
    expect(listbox.getList()?.parentElement).toBe(document.body);
  });

  it("trigger ArrowDown with empty items opens but focuses nothing", () => {
    const { trigger, listbox } = makeBare([]);
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(listbox.isOpen()).toBe(true);
    expect(listbox.getList()?.querySelectorAll(".bare-row").length).toBe(0);
  });

  it("trigger Home/End while closed is a no-op", () => {
    const { trigger, listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    expect(listbox.isOpen()).toBe(false);
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
    );
    expect(listbox.isOpen()).toBe(false);
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
    );
    expect(listbox.isOpen()).toBe(false);
  });

  it("refresh() while closed does not render or re-pin", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    expect(() => listbox.refresh()).not.toThrow();
    expect(listbox.getList()?.querySelectorAll(".bare-row").length).toBe(0);
  });

  it("refresh while open keeps the trigger focused", () => {
    const { trigger, listbox } = makeBare([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    listbox.refresh();
    expect(listbox.isOpen()).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("trigger click toggles open and closed", () => {
    const { trigger, listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    trigger.click();
    expect(listbox.isOpen()).toBe(true);
    trigger.click();
    expect(listbox.isOpen()).toBe(false);
  });

  it("Enter on the list with focus on the trigger activates nothing", () => {
    const { trigger, listbox, activated } = makeBare([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    trigger.focus();
    listbox
      .getList()
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    expect(activated).toEqual([]);
    expect(listbox.isOpen()).toBe(true);
  });

  it("multiple mode toggles aria-selected off when re-activating a selected row", () => {
    // The engine does not own the value model: the consumer's onRowActivate toggles
    // it. A mutable selected set lets us model that toggle precisely.
    const selected = new Set(["a"]);
    const items = [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ];
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => items,
      selected: () => Array.from(selected),
      isMultiple: true,
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "bare-is-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "bare-list",
        row: "bare-row",
        portal: "bare-portal",
        up: "bare-up",
        open: "bare-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      onRowActivate: index => {
        const value = items[index].value;
        if (selected.has(value)) selected.delete(value);
        else selected.add(value);
      },
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".bare-row") ?? [],
    );
    expect(rows[0].getAttribute("aria-selected")).toBe("true");
    // Activate the already-selected first row: the value model toggles it off,
    // and the engine re-reads selected() and repaints the row as unselected.
    rows[0].click();
    expect(selected.has("a")).toBe(false);
    expect(rows[0].getAttribute("aria-selected")).toBe("false");
    expect(rows[0].classList.contains("bare-is-selected")).toBe(false);
  });

  it("opening a second listbox closes the first (once-at-a-time)", () => {
    const { listbox: first } = makeBare([{ value: "a", label: "Alpha" }]);
    const { listbox: second } = makeBare([{ value: "b", label: "Beta" }]);
    first.open();
    expect(first.isOpen()).toBe(true);
    second.open();
    expect(second.isOpen()).toBe(true);
    expect(first.isOpen()).toBe(false);
  });

  it("opening a second listbox with a registry dismiss closes the first (once-at-a-time)", () => {
    const { listbox: first } = makeBare([{ value: "a", label: "Alpha" }], {
      dismiss: { register: () => () => {}, id: "x", rank: 1 },
    });
    const { listbox: second } = makeBare([{ value: "b", label: "Beta" }], {
      dismiss: { register: () => () => {}, id: "x", rank: 1 },
    });
    first.open();
    expect(first.isOpen()).toBe(true);
    second.open();
    expect(second.isOpen()).toBe(true);
    expect(first.isOpen()).toBe(false);
  });

  it("scroll on the list itself does not crash reposition", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    listbox.open();
    expect(() => {
      listbox.getList()?.dispatchEvent(new Event("scroll", { bubbles: true }));
    }).not.toThrow();
  });

  it("surface change while closed does not re-seat (reseat no-op)", () => {
    const { listbox, surfaceCbs } = makeBare([{ value: "a", label: "Alpha" }]);
    listbox.open();
    expect(surfaceCbs.length).toBe(1);
    listbox.close();
    expect(listbox.isOpen()).toBe(false);
    // Firing the surface callback after close must be a no-op.
    expect(() => surfaceCbs[0]()).not.toThrow();
  });

  it("closed list leaves no visible DOM and ignores key presses on it", () => {
    const { listbox } = makeBare([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const list = listbox.getList()!;
    expect(list.querySelectorAll(".bare-row").length).toBe(2);
    listbox.close();
    expect(listbox.isOpen()).toBe(false);
    // The closed list is hidden — no lingering visible DOM.
    expect(list.hidden).toBe(true);
    // A key press on the hidden list neither activates a row nor re-renders.
    list.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).not.toBe(list.querySelector(".bare-row"));
    expect(list.querySelectorAll(".bare-row").length).toBe(2);
  });

  it("End after the items array grew hits the stale-row guard without crashing", () => {
    const items: { value: string; label: string }[] = [{ value: "a", label: "Alpha" }];
    const { listbox } = makeBare(items);
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".bare-row") ?? [],
    );
    expect(rows).toHaveLength(1);
    rows[0].focus();
    // Grow the items array without refreshing: rowEls is now stale (1 row, 2 items).
    items.push({ value: "b", label: "Beta" });
    expect(() => {
      listbox
        .getList()
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
        );
    }).not.toThrow();
  });

  it("outside press with a null target is ignored (defensive guard)", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    listbox.open();
    expect(listbox.isOpen()).toBe(true);
    // A pointerdown whose target is null (synthetic edge case) must not close or throw.
    const evt = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(evt, "target", { value: null });
    expect(() => document.dispatchEvent(evt)).not.toThrow();
    expect(listbox.isOpen()).toBe(true);
  });
  it("scroll on a sibling node repositions the open list", () => {
    const { listbox } = makeBare([{ value: "a", label: "Alpha" }]);
    listbox.open();
    // A scroll event whose target is NOT the list must re-pin (not crash, not close).
    const sibling = document.createElement("div");
    sibling.className = "sibling";
    document.body.appendChild(sibling);
    expect(() => {
      sibling.dispatchEvent(new Event("scroll", { bubbles: true }));
    }).not.toThrow();
    expect(listbox.isOpen()).toBe(true);
  });
  it("keyboard Enter in multiple mode toggles a selected row off", () => {
    const selected = new Set(["a"]);
    const items = [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ];
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => items,
      selected: () => Array.from(selected),
      isMultiple: true,
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "bare-is-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "bare-list",
        row: "bare-row",
        portal: "bare-portal",
        up: "bare-up",
        open: "bare-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      onRowActivate: index => {
        const value = items[index].value;
        if (selected.has(value)) selected.delete(value);
        else selected.add(value);
      },
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".bare-row") ?? [],
    );
    rows[0].focus();
    // Enter on the focused (selected) row toggles it off via the key handler.
    listbox
      .getList()
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    expect(selected.has("a")).toBe(false);
    expect(rows[0].getAttribute("aria-selected")).toBe("false");
  });
});

describe("listbox engine: focusOnOpen selection (last row)", () => {
  it("focusOnOpen last lands focus on the last enabled row", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
        { value: "c", label: "Gamma", isDisabled: true },
      ],
      selected: () => [],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "last-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "last-list",
        row: "last-row",
        portal: "last-portal",
        up: "last-up",
        open: "last-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      focusOnOpen: "last",
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".last-row") ?? [],
    );
    // last enabled row is b (c is disabled); enabledFrom walks -1 from the end.
    expect(document.activeElement).toBe(rows[1]);
  });
  it("focusOnOpen selected falls back to the first row when the selection is gone", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      selected: () => ["gone"],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "last-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "last-list",
        row: "last-row",
        portal: "last-portal",
        up: "last-up",
        open: "last-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      focusOnOpen: "selected",
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".last-row") ?? [],
    );
    // selected() no longer matches any row; index stays 0 (the fallback).
    expect(document.activeElement).toBe(rows[0]);
  });

  it("focusOnOpen first keeps the default first row", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      selected: () => ["b"],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "last-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "last-list",
        row: "last-row",
        portal: "last-portal",
        up: "last-up",
        open: "last-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      focusOnOpen: "first",
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".last-row") ?? [],
    );
    // focusOnOpen="first": neither "selected" nor "last" branch; index stays 0.
    expect(document.activeElement).toBe(rows[0]);
  });

  it("cycle ArrowDown skips a disabled neighbour when the next scheme is disabled", () => {
    const activated: number[] = [];
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta", isDisabled: true },
        { value: "c", label: "Gamma" },
      ],
      selected: () => ["a"],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "last-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "last-list",
        row: "last-row",
        portal: "last-portal",
        up: "last-up",
        open: "last-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      triggerKeys: "cycle",
      onRowActivate: index => {
        activated.push(index);
      },
    });
    dispose.push(() => listbox.destroy());
    // Closed state: ArrowDown cycles the selection. b is disabled, so the
    // engine walks past it to c (index 2), not activating b.
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(activated).toEqual([2]);
  });

  it("cycle ArrowUp walks back to the previous enabled scheme and no-ops when nothing is selected", () => {
    const activated: number[] = [];
    let selectedNow: string[] = ["c"];
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta", isDisabled: true },
        { value: "c", label: "Gamma" },
      ],
      selected: () => selectedNow,
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "last-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "last-list",
        row: "last-row",
        portal: "last-portal",
        up: "last-up",
        open: "last-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      triggerKeys: "cycle",
      onRowActivate: index => {
        activated.push(index);
      },
    });
    dispose.push(() => listbox.destroy());
    // Closed state: ArrowUp from c (index 2) walks back past the disabled
    // b to a (index 0), never activating b.
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(activated).toEqual([0]);
    activated.length = 0;
    selectedNow = ["gone"];
    // A selection that no item matches makes the cycle no-op (nothing to
    // move from) rather than activating the first row by accident.
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(activated).toEqual([]);
  });
});

describe("listbox engine: focusOnOpen with a row that has no value", () => {
  // The selected-match fallback maps an undefined value to "" before testing
  // membership, so a malformed row (no value) is still addressable by the
  // empty-string selection. Exercise the ?? "" fallback directly.
  it("focusOnOpen selected matches the undefined-value row via the empty fallback", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha" },
        { value: asInvalidInput<string>(undefined), label: "No value" },
      ],
      selected: () => [""],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "fv-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "fv-list",
        row: "fv-row",
        portal: "fv-portal",
        up: "fv-up",
        open: "fv-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      focusOnOpen: "selected",
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".fv-row") ?? [],
    );
    // index 0 is 'a' (no match), index 1 is undefined → "" → matches [""].
    expect(document.activeElement).toBe(rows[1]);
  });
});

describe("listbox engine: focusOnOpen with every row disabled", () => {
  // enabledFrom returns -1 when no row is enabled, so the guard skips
  // focusOption and focus stays on the trigger (the cursor never parks on a
  // disabled row). The existing focusOnOpen tests all use enabled rows.
  it("focusOnOpen first focuses nothing when all rows are disabled", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    const cell = document.createElement("div");
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    const listbox = createListbox({
      trigger,
      items: () => [
        { value: "a", label: "Alpha", isDisabled: true },
        { value: "b", label: "Beta", isDisabled: true },
      ],
      selected: () => [],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "fd-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "fd-list",
        row: "fd-row",
        portal: "fd-portal",
        up: "fd-up",
        open: "fd-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      focusOnOpen: "first",
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    listbox.open();
    const rows = Array.from(
      listbox.getList()?.querySelectorAll<HTMLElement>(".fd-row") ?? [],
    );
    expect(rows).toHaveLength(2);
    // No row may hold focus; the trigger keeps it.
    expect(rows.some(row => row === document.activeElement)).toBe(false);
    expect(listbox.isOpen()).toBe(true);
  });
});

describe("listbox engine: refresh keeps row focus and the activedescendant live", () => {
  // A refresh rebuilds every row, which detaches the focused row. The engine
  // must move focus to the rebuilt replacement and republish the trigger's
  // aria-activedescendant, or clear the attribute when the focused row has no
  // replacement — never leave it pointing at a detached id.
  const makeRefreshable = (
    initial: readonly { value: string; label: string; isDisabled?: boolean }[],
  ) => {
    const cell = document.createElement("div");
    const trigger = document.createElement("button");
    trigger.type = "button";
    cell.appendChild(trigger);
    document.body.appendChild(cell);
    let items = initial;
    const listbox = createListbox({
      trigger,
      items: () => items,
      selected: () => [],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "rf-selected",
        disabledAttr: "disabled",
        activedescendant: "trigger",
      },
      classes: {
        list: "rf-list",
        row: "rf-row",
        portal: "rf-portal",
        up: "rf-up",
        open: "rf-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    return {
      listbox,
      trigger,
      rowEls: () =>
        Array.from(listbox.getList()?.querySelectorAll<HTMLElement>(".rf-row") ?? []),
      setItems: (next: readonly { value: string; label: string }[]) => {
        items = next;
      },
    };
  };

  it("moves focus to the rebuilt row with the same value and republishes its id", () => {
    const { listbox, trigger, rowEls } = makeRefreshable([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
    ]);
    listbox.open();
    const oldB = rowEls()[1];
    oldB.focus();
    expect(trigger.getAttribute("aria-activedescendant")).toBe(oldB.id);

    listbox.refresh();

    const newB = rowEls().find(row => row.getAttribute("data-value") === "b");
    expect(newB, "the rebuilt list still has the focused value").toBeDefined();
    expect(newB).not.toBe(oldB);
    expect(oldB.isConnected).toBe(false);
    expect(document.activeElement).toBe(newB);
    expect(trigger.getAttribute("aria-activedescendant")).toBe(newB!.id);
    expect(trigger.getAttribute("aria-activedescendant")).not.toBe(oldB.id);
  });

  it("falls back to the next enabled row when the focused value vanished", () => {
    const { listbox, trigger, rowEls, setItems } = makeRefreshable([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
      { value: "c", label: "Gamma" },
    ]);
    listbox.open();
    rowEls()[1].focus();
    setItems([
      { value: "a", label: "Alpha" },
      { value: "c", label: "Gamma" },
    ]);

    listbox.refresh();

    const live = rowEls();
    const target = live.find(row => row.getAttribute("data-value") === "c");
    expect(document.activeElement).toBe(target);
    expect(trigger.getAttribute("aria-activedescendant")).toBe(target!.id);
  });

  it("clears a stale aria-activedescendant when the trigger keeps focus", () => {
    // Focus left the row for the trigger without closing the list; the
    // trigger still names the row id. After a refresh that id belongs to a
    // detached row, so the attribute must be removed rather than dangling.
    const { listbox, trigger, rowEls } = makeRefreshable([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    listbox.open();
    const oldRow = rowEls()[0];
    oldRow.focus();
    expect(trigger.getAttribute("aria-activedescendant")).toBe(oldRow.id);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    listbox.refresh();

    expect(oldRow.isConnected).toBe(false);
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
  });
});
