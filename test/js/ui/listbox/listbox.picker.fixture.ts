// test/js/ui/listbox/listbox.picker.fixture — picker-specific listbox factories, split from listbox.fixture to keep the shared fixture under the size ceiling.
import { makeCell } from "../fixture.js";
import { cleanup, mockOverlay, stubOverlay } from "./listbox.shared.fixture.js";
import { vi } from "vitest";
import {
  type Dropdown,
  type DropdownSurface,
  createDropdown,
  createListbox,
} from "#ui/index.js";

export const bridged = (
  value: string,
  options: readonly { value: string; label: string; disabled?: boolean }[],
  extra: Record<string, unknown> = {},
): { select: HTMLSelectElement; cell: HTMLElement; dropdown: Dropdown } => {
  const { select, cell } = makeCell(value, options);
  const dropdown = createDropdown({
    overlay: mockOverlay().overlay,
    nativeSelect: select,
    ...extra,
  });
  cleanup.push(() => dropdown.destroy());
  return { select, cell, dropdown };
};

export const optionEls = (dropdown: Dropdown): HTMLButtonElement[] =>
  Array.from(
    dropdown
      .getList()
      ?.querySelectorAll<HTMLButtonElement>(".foliplus-dropdown-option") ?? [],
  );

export const makeRowPicker = (
  items: readonly { value: string; label: string; disabled?: boolean }[],
  selected: readonly string[] = [],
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
  },
) => {
  const cell = document.createElement("div");
  cell.className = "picker-cell";
  const trigger = document.createElement("div");
  trigger.className = "picker-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-label", "Color scheme");
  trigger.setAttribute("tabindex", "0");
  cell.appendChild(trigger);
  document.body.appendChild(cell);

  const activated: number[] = [];
  const onSurfaceChange = vi.fn<() => () => void>(() => () => {});
  const surface: DropdownSurface = { onSurfaceChange: onSurfaceChange as never };

  const listbox = createListbox({
    trigger,
    items: () => items,
    selected: () => selected,
    shape: {
      rowTag: "div",
      dataKey: "data-scheme-name",
      selectedClass: "foliplus-is-active",
      disabledAttr: "aria-disabled",
      activedescendant: "trigger",
      renderRow: (item, ctx) => {
        const bar = document.createElement("div");
        bar.className = "picker-bar";
        bar.textContent = item.label;
        if (ctx.selected) bar.setAttribute("data-selected", "true");
        return bar;
      },
    },
    classes: {
      list: "picker-list",
      row: "picker-row",
      portal: "is-portalled",
      up: "is-up",
      open: "is-open",
    },
    surface,
    dismiss: dismiss ?? stubOverlay(),
    onRowActivate: index => {
      activated.push(index);
    },
  });
  cleanup.push(() => listbox.destroy());
  return { cell, trigger, listbox, activated };
};

export const pickerRows = (listbox: ReturnType<typeof createListbox>) =>
  Array.from(listbox.getList()?.querySelectorAll<HTMLElement>(".picker-row") ?? []);
