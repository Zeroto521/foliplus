import {
  dispose,
  drainCleanup,
  makePicker,
  mockOverlay,
  stubOverlay,
} from "./listbox.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDropdown, createListbox } from "#ui/index.js";

afterEach(drainCleanup);

describe("dropdown adapter via engine (partial-branch coverage)", () => {
  it("carries a native option title onto the row", () => {
    const select = document.createElement("select");
    const opt = document.createElement("option");
    opt.value = "a";
    opt.textContent = "Alpha";
    opt.title = "Alpha tooltip";
    select.appendChild(opt);
    const host = document.createElement("div");
    host.appendChild(select);
    document.body.appendChild(host);

    const dropdown = createDropdown({
      overlay: mockOverlay().overlay,
      nativeSelect: select,
    });
    dispose.push(() => dropdown.destroy());
    dropdown.open();
    const row = dropdown.getList()?.querySelector(".foliplus-dropdown-option");
    expect(row?.getAttribute("title")).toBe("Alpha tooltip");
  });

  it("wraps a detached native select without crashing", () => {
    const select = document.createElement("select");
    const opt = document.createElement("option");
    opt.value = "a";
    opt.textContent = "Alpha";
    select.appendChild(opt);
    // Detached: select has no parentNode, so insertBefore is skipped.
    const dropdown = createDropdown({
      overlay: mockOverlay().overlay,
      nativeSelect: select,
    });
    dispose.push(() => dropdown.destroy());
    expect(dropdown.element.querySelector("select")).not.toBeNull();
  });

  it("setValue on a standalone dropdown has no native select to write", () => {
    const dropdown = createDropdown({
      overlay: mockOverlay().overlay,
      items: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
    });
    dispose.push(() => dropdown.destroy());
    expect(() => dropdown.setValue("b")).not.toThrow();
    expect(dropdown.getValue()).toBe("b");
  });

  it('commits an empty value through the bridged select (?? "" fallback)', () => {
    // A bridged select with an empty-value option: activating it writes native.value
    // to "", so valuesOf() returns [] and commit()'s `values[0] ?? ""` fallback runs.
    const select = document.createElement("select");
    const placeholderOpt = document.createElement("option");
    placeholderOpt.value = "";
    placeholderOpt.textContent = "Choose…";
    select.appendChild(placeholderOpt);
    const realOpt = document.createElement("option");
    realOpt.value = "a";
    realOpt.textContent = "Alpha";
    select.appendChild(realOpt);
    const host = document.createElement("div");
    host.appendChild(select);
    document.body.appendChild(host);

    const onChange = vi.fn();
    const dropdown = createDropdown({
      overlay: mockOverlay().overlay,
      nativeSelect: select,
      onChange,
    });
    dispose.push(() => dropdown.destroy());
    dropdown.open();
    const rows = Array.from(
      dropdown.getList()?.querySelectorAll<HTMLElement>(".foliplus-dropdown-option") ??
        [],
    );
    // rows[0] is the empty-value option.
    rows[0].click();
    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls[0][0]).toBe("");
    expect(select.value).toBe("");
  });
});

let restoreGlobal: (() => void) | null = null;
const countGlobal = () => {
  const doc = new Set<string>();
  const win = new Set<string>();
  const wadd = window.addEventListener.bind(window);
  const wremove = window.removeEventListener.bind(window);
  const dadd = document.addEventListener.bind(document);
  const dremove = document.removeEventListener.bind(document);
  const key = (type: string, opts?: boolean | AddEventListenerOptions) =>
    type + (opts === true ? "|cap" : "");
  window.addEventListener = function (
    type: string,
    fn: EventListener,
    opts?: boolean | AddEventListenerOptions,
  ) {
    win.add(key(type, opts));
    return wadd(type, fn, opts);
  } as typeof window.addEventListener;
  window.removeEventListener = function (
    type: string,
    fn: EventListener,
    opts?: boolean | EventListenerOptions,
  ) {
    win.delete(key(type, opts as boolean | AddEventListenerOptions));
    return wremove(type, fn, opts);
  } as typeof window.removeEventListener;
  document.addEventListener = function (
    type: string,
    fn: EventListener,
    opts?: boolean | AddEventListenerOptions,
  ) {
    doc.add(key(type, opts));
    return dadd(type, fn, opts);
  } as typeof document.addEventListener;
  document.removeEventListener = function (
    type: string,
    fn: EventListener,
    opts?: boolean | EventListenerOptions,
  ) {
    doc.delete(key(type, opts as boolean | AddEventListenerOptions));
    return dremove(type, fn, opts);
  } as typeof document.removeEventListener;
  restoreGlobal = () => {
    window.addEventListener = wadd;
    window.removeEventListener = wremove;
    document.addEventListener = dadd;
    document.removeEventListener = dremove;
  };
  return () => ({ doc: doc.size, win: win.size, total: doc.size + win.size });
};
afterEach(() => {
  restoreGlobal?.();
  restoreGlobal = null;
});

it("constructing without opening binds no document/window listeners", () => {
  const read = countGlobal();
  const before = read();
  const { listbox } = makePicker([
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta", isDisabled: true },
  ]);
  const afterConstruct = read();
  expect(afterConstruct).toEqual(before);
  listbox.destroy();
  expect(read()).toEqual(before);
});

it("registry panels() drops the wrapper once the trigger is detached", () => {
  // The entry's panels() closure reads wrapper.isConnected at call time.
  // A trigger removed from the DOM is no longer a containment surface:
  // the panel list shrinks to the portalled list alone, so an outside
  // press on the (detached) trigger location cannot count as inside.
  const trigger = document.createElement("button");
  trigger.type = "button";
  const cell = document.createElement("div");
  cell.appendChild(trigger);
  document.body.appendChild(cell);
  const registered: { panels: () => Element[] }[] = [];
  const listbox = createListbox({
    trigger,
    items: () => [{ value: "a", label: "Alpha" }],
    selected: () => [],
    shape: {
      rowTag: "button",
      dataKey: "data-value",
      selectedClass: "own-selected",
      disabledAttr: "disabled",
      activedescendant: "none",
    },
    classes: {
      list: "own-list",
      row: "own-row",
      portal: "own-portal",
      up: "own-up",
      open: "own-open",
    },
    surface: { onSurfaceChange: () => () => {} },
    dismiss: {
      register: entry => {
        registered.push(entry);
        return () => {};
      },
      id: "x",
      rank: 1,
    },
    onRowActivate: () => {},
  });
  listbox.open();
  expect(registered.length).toBe(1);
  const entry = registered[0] as { panels: () => Element[] };
  const wrapper = trigger.parentElement!;
  const list = listbox.getList()!;
  expect(entry.panels()).toEqual([wrapper, list]);
  // Detach the trigger: the wrapper is no longer connected, so the
  // containment drops to the portalled list only.
  cell.remove();
  expect(wrapper.isConnected).toBe(false);
  expect(entry.panels()).toEqual([list]);
  listbox.destroy();
});

it("open then close returns the global listener count to baseline", () => {
  const read = countGlobal();
  const before = read();
  const { listbox } = makePicker([
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
  ]);
  listbox.open();
  // Open binds window scroll+resize (2) for the portal placement.
  expect(read().win).toBeGreaterThanOrEqual(before.win + 2);
  listbox.close();
  expect(read()).toEqual(before);
  listbox.destroy();
  expect(read()).toEqual(before);
});

it("open + close drains every document/window listener when the registry dismiss is used", () => {
  const read = countGlobal();
  const before = read();
  const trigger = document.createElement("button");
  trigger.type = "button";
  const cell = document.createElement("div");
  cell.appendChild(trigger);
  document.body.appendChild(cell);
  const registered: unknown[] = [];
  const listbox = createListbox({
    trigger,
    items: () => [{ value: "a", label: "Alpha" }],
    selected: () => [],
    shape: {
      rowTag: "button",
      dataKey: "data-value",
      selectedClass: "own-selected",
      disabledAttr: "disabled",
      activedescendant: "none",
    },
    classes: {
      list: "own-list",
      row: "own-row",
      portal: "own-portal",
      up: "own-up",
      open: "own-open",
    },
    surface: { onSurfaceChange: () => () => {} },
    dismiss: {
      register: entry => {
        registered.push(entry);
        return () => {};
      },
      id: "x",
      rank: 1,
    },
    onRowActivate: () => {},
  });
  listbox.open();
  expect(registered.length).toBe(1);
  // The engine still binds the scroll/resize/fullscreenchange mount listeners,
  // so the open count must exceed baseline.
  expect(read().total).toBeGreaterThan(before.total);
  listbox.close();
  expect(read()).toEqual(before);
  listbox.destroy();
  expect(read()).toEqual(before);
});

it("a portalled listbox leaves outside-press dismissal to the injected registry", () => {
  const read = countGlobal();
  const before = read();
  const trigger = document.createElement("button");
  trigger.type = "button";
  const cell = document.createElement("div");
  cell.appendChild(trigger);
  document.body.appendChild(cell);
  const listbox = createListbox({
    trigger,
    items: () => [{ value: "a", label: "Alpha" }],
    selected: () => [],
    shape: {
      rowTag: "button",
      dataKey: "data-value",
      selectedClass: "nodown-selected",
      disabledAttr: "disabled",
      activedescendant: "none",
    },
    classes: {
      list: "nodown-list",
      row: "nodown-row",
      portal: "nodown-portal",
      up: "nodown-up",
      open: "nodown-open",
    },
    surface: { onSurfaceChange: () => () => {} },
    dismiss: stubOverlay(),
    onRowActivate: () => {},
  });
  listbox.open();
  const outside = document.createElement("div");
  document.body.appendChild(outside);
  outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(listbox.getList()?.hidden).toBe(false);
  listbox.close();
  expect(read()).toEqual(before);
  listbox.destroy();
  outside.remove();
  expect(read()).toEqual(before);
});

describe("listbox engine: inline mount returns the list to its host", () => {
  // The scheme picker is the only inline consumer (portal:false) and it sets
  // detachOnClose:true, so the engine's close-back-to-wrapper branch (the
  // inline ternary in close()) is never reached by the picker tests. These
  // exercise it directly so the inline mount/close contract is covered.
  const makeInline = (
    opts: {
      inlineHost?: () => HTMLElement;
      detachOnClose?: boolean;
      triggerDetached?: boolean;
      onPosition?: () => void;
    } = {},
  ) => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    // The trigger lives in a mount cell; the inline host is a DISTINCT element
    // so the close-back wrapper branch (inlineHost vs parentElement) is
    // observably different — a broken ternary parks the list in the wrong place.
    const cell = document.createElement("div");
    cell.className = "inline-cell";
    document.body.appendChild(cell);
    const host = document.createElement("div");
    host.className = "inline-host";
    document.body.appendChild(host);
    if (!opts.triggerDetached) cell.appendChild(trigger);
    const listbox = createListbox({
      trigger,
      items: () => [{ value: "a", label: "Alpha" }],
      selected: () => [],
      isInline: true,
      inlineHost: opts.inlineHost,
      detachOnClose: opts.detachOnClose ?? false,
      onPosition: opts.onPosition,
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "inline-is-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "inline-list",
        row: "inline-row",
        portal: "inline-portal",
        up: "inline-up",
        open: "inline-open",
      },
      surface: { onSurfaceChange: () => () => {} },
      dismiss: stubOverlay(),
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    return { trigger, cell, host, listbox };
  };

  it("inline open mounts into the inline host and close returns it there", () => {
    const { host, listbox } = makeInline({ inlineHost: () => host });
    listbox.open();
    expect(listbox.getList()?.parentElement).toBe(host);
    expect(listbox.getList()?.classList.contains("inline-portal")).toBe(false);
    expect(listbox.isOpen()).toBe(true);
    listbox.close();
    expect(listbox.getList()?.parentElement).toBe(host);
    expect(listbox.isOpen()).toBe(false);
  });

  it("inline host falls back to the trigger parent when inlineHost is omitted", () => {
    const { cell, listbox } = makeInline();
    listbox.open();
    // inlineHost is undefined → the engine falls back to trigger.parentElement.
    expect(listbox.getList()?.parentElement).toBe(cell);
    listbox.close();
    expect(listbox.getList()?.parentElement).toBe(cell);
  });

  it("inline host falls back to the trigger itself when it has no parent", () => {
    const { trigger, listbox } = makeInline({ triggerDetached: true });
    listbox.open();
    // inlineHost omitted + trigger detached → the engine falls back to the trigger.
    expect(listbox.getList()?.parentElement).toBe(trigger);
    listbox.close();
    expect(listbox.getList()?.parentElement).toBe(trigger);
  });

  it("inline refresh keeps the CSS-anchored placement and publishes a position pass", () => {
    // positionList writes fixed coordinates + the portal class for portalled
    // lists; an inline list is anchored by its own CSS, so refresh must not
    // run that pass (it would pin the inline list to the viewport forever) and
    // instead lets the consumer publish its measurement through onPosition.
    const onPosition = vi.fn();
    const { listbox } = makeInline({ onPosition });
    listbox.open();
    onPosition.mockClear();

    listbox.refresh();

    const list = listbox.getList() as HTMLElement;
    expect(list.classList.contains("inline-portal")).toBe(false);
    expect(list.style.position).toBe("");
    expect(onPosition).toHaveBeenCalledTimes(1);
  });
});

describe("caller-supplied list id", () => {
  it("uses the consumer id instead of generating one and links the trigger", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    const listbox = createListbox({
      id: "consumer-list",
      trigger,
      items: () => [],
      selected: () => [],
      shape: {
        rowTag: "button",
        dataKey: "data-value",
        selectedClass: "is-selected",
        disabledAttr: "disabled",
        activedescendant: "none",
      },
      classes: {
        list: "consumer-list",
        row: "consumer-row",
        portal: "consumer-portal",
        up: "consumer-up",
        open: "consumer-open",
      },
      dismiss: stubOverlay(),
      onRowActivate: () => {},
    });
    dispose.push(() => listbox.destroy());
    expect(listbox.getList()?.id).toBe("consumer-list");
    expect(trigger.getAttribute("aria-controls")).toBe("consumer-list");
    expect(trigger.getAttribute("aria-owns")).toBe("consumer-list");
  });
});
