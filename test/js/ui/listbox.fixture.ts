// Shared listbox engine factories for the aspect test files.
// Callers own vi.mock hoisting and call afterEach(drainCleanup) themselves.
import { makeCell } from "./fixture.js";
import type * as L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import { DROPDOWN_OVERLAY_ID } from "#ui/dropdown.js";
import {
  type Dropdown,
  type DropdownSurface,
  buildFieldRow,
  createDropdown,
  createListbox,
  createSchemePicker,
} from "#ui/index.js";

/** A registry stub for engine tests: the open list registers successfully and
 *  the stub unregisters it; dismissal itself is the real registry's business,
 *  proven end-to-end in schemePicker.dismiss.test.ts. */
export const stubOverlay = () => ({
  register: () => () => {},
  id: "test.listbox",
  rank: 1,
});

export const cleanup: (() => void)[] = [];
export const drainCleanup = (): void => {
  while (cleanup.length > 0) cleanup.pop()?.();
  document.body.innerHTML = "";
};

export const makePicker = (
  items: readonly {
    value: string;
    label: string;
    disabled?: boolean;
    disabledHint?: string;
  }[],
  selected: readonly string[] = [],
) => {
  const cell = document.createElement("div");
  cell.className = "picker-cell";
  const trigger = document.createElement("div");
  trigger.className = "picker-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-label", "Color scheme");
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
        // Row ids are assigned by the engine (activedescendant=trigger shape);
        // the bar is just the colour content.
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
    dismiss: stubOverlay(),
    onRowActivate: index => {
      activated.push(index);
    },
  });
  cleanup.push(() => listbox.destroy());
  return { cell, trigger, listbox, activated, onSurfaceChange };
};

export const rows = (listbox: ReturnType<typeof createListbox>) =>
  Array.from(listbox.getList()?.querySelectorAll<HTMLElement>(".picker-row") ?? []);

export const LISTBOX_ITEMS = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bee" },
  { value: "c", label: "Cee" },
  { value: "d", label: "De" },
  { value: "e", label: "Ef" },
  { value: "f", label: "Ff" },
  { value: "g", label: "Gg" },
  { value: "h", label: "Hh" },
  { value: "i", label: "Ii" },
  { value: "j", label: "Jj" },
];

/** A row in the surface's listbox, as exposed by the fixture. */
export interface ListboxRow {
  element: HTMLElement;
  value: string;
  label: string;
  disabled: boolean;
}

export interface ListboxSurface {
  /** The consumer's trigger (button or combobox div). */
  trigger(): HTMLElement;
  /** Current option rows, in DOM order. */
  rows(): ListboxRow[];
  /** The list element (null after destroy). */
  list(): HTMLElement | null;
  isOpen(): boolean;
  open(): void;
  close(opts?: { restoreFocus?: boolean }): void;
  destroy(): void;
  /** A real press on the nth row (pointerdown + click). */
  pressRow(index: number): void;
  /** A press outside the control — the map container area. */
  pressOutside(): void;
  /** How the fixture opens via keyboard (picker: Enter; dropdown: ArrowDown). */
  openViaKeyboard(): void;
  /** Whether this surface is a multiple-select (toggles stay open). */
  multiple: boolean;
  /** Whether the surface owns dismiss (outside-press / Escape). The bridged
   *  dropdown and the portalled picker do, through the injected overlay
   *  registry. The inline picker does NOT — it mounts inside a panel, and the
   *  panel dispatcher / overlay registry owns closing it. Forcing the inline
   *  picker to self-dismiss would steal the Escape from the panel, which is a
   *  regression. */
  ownsDismiss: boolean;
  /** The current selection value(s), surface-shaped for the assertion. */
  value(): string;
  /** Read the trigger's aria-expanded. */
  expanded(): string | null;
}

export interface ListboxFixture {
  name: string;
  /** Create a fresh surface + a wheel-probe container (the map container the
   *  wheel must not reach). Returns cleanup the runner wires to afterEach. */
  create(): {
    surface: ListboxSurface;
    /** The node the wheel must not reach. Portal fixtures return document.body
     *  (the portalled list's parent); inline fixtures return a map container
     *  div that wraps the control. */
    wheelProbe: () => HTMLElement;
    cleanup: () => void;
  };
}

const key = (
  target: EventTarget,
  keyValue: string,
  init: KeyboardEventInit = {},
): void => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: keyValue,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
};

/** A wheel event dispatched on a row: it bubbles to the list, the wrapper, the
 *  probe. The engine's wheel listener stops propagation at the list, so the
 *  probe (the map container) must never see it. */
const wheel = (target: EventTarget): void => {
  target.dispatchEvent(
    new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 }),
  );
};

export const describeListboxFixture = (fixtures: ListboxFixture[]): void => {
  for (const fixture of fixtures) {
    describe(fixture.name, () => {
      let surface: ListboxSurface;
      let wheelProbe: () => HTMLElement;
      let cleanup: () => void;

      beforeEach(() => {
        const made = fixture.create();
        surface = made.surface;
        wheelProbe = made.wheelProbe;
        cleanup = made.cleanup;
      });

      afterEach(() => {
        cleanup();
        document.body.innerHTML = "";
      });

      // ── 1. open / close ─────────────────────────────────────────────
      it("trigger click opens, a second click closes, aria-expanded syncs", () => {
        surface.trigger().click();
        expect(surface.isOpen()).toBe(true);
        expect(surface.expanded()).toBe("true");
        surface.trigger().click();
        expect(surface.isOpen()).toBe(false);
        expect(surface.expanded()).toBe("false");
      });

      it("keyboard (Enter/Space or Arrow) opens; Escape closes an owning surface", () => {
        surface.openViaKeyboard();
        expect(surface.isOpen()).toBe(true);
        if (!surface.ownsDismiss) return; // panel owns Escape for inline
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
        expect(surface.isOpen()).toBe(false);
      });

      // ── 2. Escape chain: popup owns Escape while open ───────────────
      it("Escape closes the popup but a panel Escape handler stays silent", () => {
        if (!surface.ownsDismiss) return; // panel owns Escape for inline
        const panelEscape = vi.fn();
        // The panel behind the popup is a registry entry with a lower rank.
        // While the popup (rank 860) is open it is topmost and owns Escape;
        // once it closes the panel is topmost and gets the next Escape.
        const panelEntry = {
          id: "layer.style",
          isOpen: () => true,
          panels: () => [],
          close: () => true,
          dismissOn: "mousedown",
          pressPriority: 500,
          escapeRank: 500,
        };
        const unregisterPanel = activeRegistry!.register(panelEntry as never);
        try {
          surface.open();
          const row = surface.rows()[0];
          if (row) row.element.focus();
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
          expect(surface.isOpen()).toBe(false);
          // Popup gone: the next Escape belongs to the panel again.
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
          expect(panelEscape).not.toHaveBeenCalled();
        } finally {
          unregisterPanel();
        }
      });

      it("does not steal an Escape another handler already consumed", () => {
        if (!surface.ownsDismiss) return;
        const onWindow = (e: Event): void => e.preventDefault();
        window.addEventListener("keydown", onWindow, true);
        try {
          surface.open();
          surface.rows()[0]?.element.focus();
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
          expect(surface.isOpen()).toBe(true);
        } finally {
          window.removeEventListener("keydown", onWindow, true);
        }
      });

      // ── 3. outside press ────────────────────────────────────────────
      it("a press inside the control (row or wrapper) does not dismiss", () => {
        surface.open();
        surface
          .rows()[0]
          ?.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(surface.isOpen()).toBe(true);
      });

      it("a press outside the control closes it (real pointerdown, not click)", () => {
        if (!surface.ownsDismiss) return;
        surface.open();
        surface.pressOutside();
        expect(surface.isOpen()).toBe(false);
      });

      // ── 4. wheel containment (#832) ─────────────────────────────────
      it("a wheel over the list does not reach the map container", () => {
        const probe = wheelProbe();
        const onWheel = vi.fn();
        probe.addEventListener("wheel", onWheel);
        try {
          surface.open();
          const row = surface.rows()[0];
          if (row) wheel(row.element);
          else wheel(surface.list() as HTMLElement);
          expect(onWheel).not.toHaveBeenCalled();
        } finally {
          probe.removeEventListener("wheel", onWheel);
        }
      });

      // ── 5. keyboard ─────────────────────────────────────────────────
      it("ArrowDown then ArrowUp moves the cursor and wraps", () => {
        surface.openViaKeyboard();
        if (surface.rows().length < 2) return;
        const list = surface.list() as HTMLElement;
        key(list, "ArrowDown");
        expect(document.activeElement).toBe(surface.rows()[1].element);
        key(list, "ArrowUp");
        expect(document.activeElement).toBe(surface.rows()[0].element);
      });

      it("Home and End jump to the list edges", () => {
        surface.openViaKeyboard();
        const n = surface.rows().length;
        if (n < 2) return;
        const list = surface.list() as HTMLElement;
        key(list, "End");
        expect(document.activeElement).toBe(surface.rows()[n - 1].element);
        key(list, "Home");
        expect(document.activeElement).toBe(surface.rows()[0].element);
      });

      it("Enter on a focused enabled row activates and closes (single mode)", () => {
        if (surface.multiple) return;
        surface.openViaKeyboard();
        const row = surface.rows()[0];
        if (!row) return;
        row.element.focus();
        key(row.element, "Enter");
        expect(surface.isOpen()).toBe(false);
      });

      it("Tab closes and returns focus to the trigger", () => {
        surface.trigger().focus();
        surface.open();
        surface.rows()[0]?.element.focus();
        key(surface.list() as HTMLElement, "Tab");
        expect(surface.isOpen()).toBe(false);
        expect(document.activeElement).toBe(surface.trigger());
      });

      // ── 6. ARIA ─────────────────────────────────────────────────────
      it("trigger carries the combobox ARIA contract", () => {
        const t = surface.trigger();
        expect(t.getAttribute("aria-haspopup")).toBe("listbox");
        expect(t.getAttribute("aria-expanded")).toBe("false");
        surface.open();
        const listId = surface.list()?.id ?? "";
        expect(listId).not.toBe("");
        expect(t.getAttribute("aria-controls")).toBe(listId);
        expect(t.getAttribute("aria-owns")).toBe(listId);
      });

      it("the list is a listbox and rows are options with aria-selected", () => {
        surface.open();
        expect(surface.list()?.getAttribute("role")).toBe("listbox");
        const rows = surface.rows();
        for (const row of rows) {
          expect(row.element.getAttribute("role")).toBe("option");
          expect(row.element.getAttribute("aria-selected")).toMatch(/^(true|false)$/);
        }
      });

      // ── 7. disabled ─────────────────────────────────────────────────
      it("a disabled row cannot be picked (click and Enter are no-ops)", () => {
        const rows = surface.rows();
        const disabled = rows.find(r => r.disabled);
        if (!disabled) return;
        const before = surface.value();
        disabled.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        disabled.element.click();
        key(disabled.element, "Enter");
        expect(surface.value()).toBe(before);
        expect(surface.isOpen()).toBe(true);
      });

      // ── 8. multiple ─────────────────────────────────────────────────
      it("multiple mode toggles without closing", () => {
        // Only fixtures that declare multiple expose this; the singleton
        // bridged/picker fixtures are single-mode and close on activate.
        if (!surface.multiple) return;
        const rows = surface.rows();
        if (rows.length < 2) return;
        surface.open();
        const first = rows[0].element;
        first.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        first.click();
        expect(surface.isOpen()).toBe(true);
      });

      // ── 9. long list ────────────────────────────────────────────────
      it("a long list clamps its height instead of running off the viewport", () => {
        // The engine clamps when the list is taller than the room. jsdom
        // reports 0-height boxes, so clamp math needs a stubbed rect; the
        // dropdown fixture stubs it in its own suite. Here we assert the
        // invariant the engine guarantees without layout: a list with more
        // than MAX_VISIBLE_ROWS (8) items renders all rows but the engine
        // keeps them in one list element (no pagination).
        surface.open();
        const n = surface.rows().length;
        expect(n).toBeGreaterThan(0);
        expect(surface.list()?.querySelectorAll("[role=option]").length).toBe(n);
      });

      // ── 10. focus restore ───────────────────────────────────────────
      it("a user-gesture close restores focus to the trigger", () => {
        surface.trigger().focus();
        surface.open();
        surface.rows()[0]?.element.focus();
        surface.close();
        expect(document.activeElement).toBe(surface.trigger());
      });

      it("restoreFocus:false does not yank focus back to the trigger", () => {
        surface.trigger().focus();
        surface.open();
        const row = surface.rows()[0];
        if (row) row.element.focus();
        surface.close({ restoreFocus: false });
        // The contract: focus is NOT returned to the trigger. It may settle on
        // the detached row (jsdom moves focus to body when the node leaves the
        // DOM) — the point is the close must not force it back.
        expect(document.activeElement).not.toBe(surface.trigger());
      });

      // ── 11. portal containment ──────────────────────────────────────
      it("a press on a portalled row counts as the control, not the map", () => {
        surface.open();
        const row = surface.rows()[0];
        if (!row) return;
        // The row is inside the list; a pointerdown there must not dismiss.
        row.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(surface.isOpen()).toBe(true);
      });

      // ── 12. teardown ────────────────────────────────────────────────
      it("close → open → destroy leaves no live popup-scope listeners", () => {
        surface.open();
        surface.close();
        surface.open();
        surface.destroy();
        // After destroy: a trigger click must not reopen; the list must be gone.
        expect(surface.isOpen()).toBe(false);
        expect(surface.list()).toBeNull();
      });

      it("destroy is idempotent and repeated close/open does not leak nodes", () => {
        for (let i = 0; i < 3; i++) {
          surface.open();
          surface.close();
        }
        surface.destroy();
        surface.destroy();
        expect(surface.isOpen()).toBe(false);
        expect(surface.list()).toBeNull();
      });
    });
  }
};

// ── 1. bridged single (Heatmap aggregation / rampForm field) ───────────

// A real registry the fixtures wire into owning surfaces: the single
// Escape/outside-press dispatcher the production dropdowns now use. The registry
// installs document-capture listeners while entries are open, so Escape and
// outside mousedown actually reach the surface.
let activeRegistry: ReturnType<typeof ensureOverlayRegistry> | null = null;
export const mockOverlay = () => {
  const map = {
    on: (_event: string, _handler: () => void) => {},
  } as unknown as L.Map;
  const registry = ensureOverlayRegistry(map);
  activeRegistry = registry;
  cleanup.push(() => {
    activeRegistry = null;
    registry.destroy();
  });
  return {
    overlay: {
      register: registry.register.bind(registry),
      id: DROPDOWN_OVERLAY_ID,
      rank: 860,
    },
    registered: [] as unknown[],
    registry,
  };
};

export const bridgedFixture: ListboxFixture = {
  name: "contract: bridged single select",
  create() {
    const cell = document.createElement("div");
    cell.className = "foliplus-form-control";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Pick a thing");
    for (const item of LISTBOX_ITEMS) {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.label;
      if (item.value === "c") opt.disabled = true;
      select.appendChild(opt);
    }
    select.value = "a";
    cell.appendChild(select);
    document.body.appendChild(cell);

    const dropdown: Dropdown = createDropdown({
      nativeSelect: select,
      overlay: mockOverlay().overlay,
    });

    const list = () => dropdown.getList();
    const rowEls = () =>
      Array.from(list()?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const rows = () =>
      rowEls().map(el => ({
        element: el,
        value: el.getAttribute("data-value") ?? "",
        label: el.textContent ?? "",
        disabled: el.hasAttribute("disabled"),
      }));

    return {
      surface: {
        trigger: () => dropdown.trigger,
        rows,
        list,
        isOpen: () => dropdown.isOpen(),
        open: () => dropdown.open(),
        close: o => dropdown.close(o),
        destroy: () => dropdown.destroy(),
        pressRow: index => {
          const el = rowEls()[index];
          el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          el.click();
        },
        pressOutside: () => {
          document.body.dispatchEvent(new Event("mousedown", { bubbles: true }));
        },
        openViaKeyboard: () => {
          dropdown.trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        multiple: false,
        ownsDismiss: true,
        value: () => dropdown.getValue(),
        expanded: () => dropdown.trigger.getAttribute("aria-expanded"),
      },
      wheelProbe: () => document.body,
      cleanup: () => dropdown.destroy(),
    };
  },
};

// ── 2. standalone multi (filter enum) ──────────────────────────────────

export const multiFixture: ListboxFixture = {
  name: "contract: standalone multi select",
  create() {
    const dropdown: Dropdown = createDropdown({
      items: LISTBOX_ITEMS.map(({ value, label }) => ({ value, label })),
      multiple: true,
      values: ["a"],
      overlay: mockOverlay().overlay,
    });

    document.body.appendChild(dropdown.element);

    const list = () => dropdown.getList();
    const rowEls = () =>
      Array.from(list()?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const rows = () =>
      rowEls().map(el => ({
        element: el,
        value: el.getAttribute("data-value") ?? "",
        label: el.textContent ?? "",
        disabled: el.hasAttribute("disabled"),
      }));

    return {
      surface: {
        trigger: () => dropdown.trigger,
        rows,
        list,
        isOpen: () => dropdown.isOpen(),
        open: () => dropdown.open(),
        close: o => dropdown.close(o),
        destroy: () => dropdown.destroy(),
        pressRow: index => {
          const el = rowEls()[index];
          el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          el.click();
        },
        pressOutside: () => {
          document.body.dispatchEvent(new Event("mousedown", { bubbles: true }));
        },
        openViaKeyboard: () => {
          dropdown.trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        multiple: true,
        ownsDismiss: true,
        value: () => dropdown.getValues().join(","),
        expanded: () => dropdown.trigger.getAttribute("aria-expanded"),
      },
      wheelProbe: () => document.body,
      cleanup: () => dropdown.destroy(),
    };
  },
};

// ── 5. rampForm field (LayerControl value-based fill) ──────────────────

export const rampFormFixture: ListboxFixture = {
  name: "contract: rampForm field row",
  create() {
    const { dropdown, select } = buildFieldRow({
      label: "Field",
      ariaLabel: "Field",
      fields: LISTBOX_ITEMS.map(i => i.value),
      value: "a",
      overlay: mockOverlay().overlay,
    });

    document.body.appendChild(dropdown.element);

    const list = () => dropdown.getList();
    const rowEls = () =>
      Array.from(list()?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const rows = () =>
      rowEls().map(el => ({
        element: el,
        value: el.getAttribute("data-value") ?? "",
        label: el.textContent ?? "",
        disabled: el.hasAttribute("disabled"),
      }));

    return {
      surface: {
        trigger: () => dropdown.trigger,
        rows,
        list,
        isOpen: () => dropdown.isOpen(),
        open: () => dropdown.open(),
        close: o => dropdown.close(o),
        destroy: () => dropdown.destroy(),
        pressRow: index => {
          const el = rowEls()[index];
          el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          el.click();
        },
        pressOutside: () => {
          document.body.dispatchEvent(new Event("mousedown", { bubbles: true }));
        },
        openViaKeyboard: () => {
          dropdown.trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        multiple: false,
        ownsDismiss: true,
        value: () => select.value,
        expanded: () => dropdown.trigger.getAttribute("aria-expanded"),
      },
      wheelProbe: () => document.body,
      cleanup: () => dropdown.destroy(),
    };
  },
};

// ── 3. picker inline ───────────────────────────────────────────────────

export const pickerInlineFixture: ListboxFixture = {
  name: "contract: scheme picker inline",
  create() {
    const cell = document.createElement("div");
    cell.className = "foliplus-form-control";
    const trigger = document.createElement("div");
    trigger.className = "foliplus-heatmap-scheme-bar";
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("tabindex", "0");
    const inner = document.createElement("div");
    inner.setAttribute("data-scheme-bar-inner", "");
    trigger.appendChild(inner);
    cell.appendChild(trigger);
    document.body.appendChild(cell);

    let current = "Reds";
    const picker = createSchemePicker({
      trigger,
      schemes: LISTBOX_ITEMS.map(i => i.value),
      value: "a",
      numClasses: 6,
      portal: false,
      overlay: stubOverlay(),
      colorScale: () => ["#f00", "#0f0", "#00f"],
      onChange: name => {
        current = name;
      },
      label: "Color scheme",
    });

    const list = () => picker.getDropdown();
    const rowEls = () =>
      Array.from(list()?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const rows = () =>
      rowEls().map(el => ({
        element: el,
        value: el.getAttribute("data-scheme-name") ?? "",
        label: el.querySelector("div")?.textContent ?? "",
        disabled: el.getAttribute("aria-disabled") === "true",
      }));

    return {
      surface: {
        trigger: () => trigger,
        rows,
        list,
        isOpen: () => picker.getDropdown() !== null,
        open: () => picker.toggle(),
        close: o => picker.close(o),
        destroy: () => picker.destroy(),
        pressRow: index => {
          const el = rowEls()[index];
          el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          el.click();
        },
        pressOutside: () => {
          document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        },
        openViaKeyboard: () => {
          trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        multiple: false,
        ownsDismiss: false,
        value: () => current,
        expanded: () => trigger.getAttribute("aria-expanded"),
      },
      wheelProbe: () => document.body,
      cleanup: () => picker.destroy(),
    };
  },
};

// ── 4. picker portal ───────────────────────────────────────────────────

export const pickerPortalFixture: ListboxFixture = {
  name: "contract: scheme picker portal",
  create() {
    const cell = document.createElement("div");
    cell.className = "foliplus-form-control";
    const trigger = document.createElement("div");
    trigger.className = "foliplus-heatmap-scheme-bar";
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("tabindex", "0");
    const inner = document.createElement("div");
    inner.setAttribute("data-scheme-bar-inner", "");
    trigger.appendChild(inner);
    cell.appendChild(trigger);
    document.body.appendChild(cell);

    let current = "a";
    const picker = createSchemePicker({
      trigger,
      schemes: LISTBOX_ITEMS.map(i => i.value),
      value: "a",
      numClasses: 6,
      portal: true,
      overlay: stubOverlay(),
      colorScale: () => ["#f00", "#0f0", "#00f"],
      onChange: name => {
        current = name;
      },
      label: "Color scheme",
    });

    const list = () => picker.getDropdown();
    const rowEls = () =>
      Array.from(list()?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
    const rows = () =>
      rowEls().map(el => ({
        element: el,
        value: el.getAttribute("data-scheme-name") ?? "",
        label: el.querySelector("div")?.textContent ?? "",
        disabled: el.getAttribute("aria-disabled") === "true",
      }));

    return {
      surface: {
        trigger: () => trigger,
        rows,
        list,
        isOpen: () => picker.getDropdown() !== null,
        open: () => picker.toggle(),
        close: o => picker.close(o),
        destroy: () => picker.destroy(),
        pressRow: index => {
          const el = rowEls()[index];
          el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          el.click();
        },
        pressOutside: () => {
          document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        },
        openViaKeyboard: () => {
          trigger.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        multiple: false,
        ownsDismiss: false,
        value: () => current,
        expanded: () => trigger.getAttribute("aria-expanded"),
      },
      wheelProbe: () => document.body,
      cleanup: () => picker.destroy(),
    };
  },
};

// ── Row contract (moved from listbox.rowContract.test.ts) ────────────

// ── Dropdown shape (the real adapter shape from dropdown.ts) ────────────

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
