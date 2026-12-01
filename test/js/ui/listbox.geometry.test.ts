// test/js/ui/listbox.geometry — positionList keeps geometry reads constant in row count.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createListbox } from "#ui/index.js";

type LayoutOp = "rect" | "offset" | "style" | "scroll" | "client";
type Op = LayoutOp | "write";
type Counts = Record<LayoutOp | "writes" | "forced", number>;
type Phase = "open" | "scroll";
type Sample = Record<Phase, Counts>;

const ops: Op[] = [];
let dirty = false;
let forcedBatches = 0;
const restorers: (() => void)[] = [];

const noteRead = (kind: LayoutOp): void => {
  ops.push(kind);
  if (dirty) {
    forcedBatches++;
    dirty = false;
  }
};
const noteWrite = (): void => {
  ops.push("write");
  dirty = true;
};
const resetOps = (): void => {
  ops.length = 0;
  dirty = false;
  forcedBatches = 0;
};

// Wrap the nearest descriptor in the prototype chain so every layout read the
// listbox placement path can reach is counted, not just getBoundingClientRect.
const spyGetter = (proto: object, prop: string, op: LayoutOp): void => {
  let target: object | null = proto;
  while (target) {
    const desc = Object.getOwnPropertyDescriptor(target, prop);
    if (desc?.get) {
      const original = desc.get;
      Object.defineProperty(target, prop, {
        configurable: true,
        get(this: unknown) {
          noteRead(op);
          return original.call(this);
        },
      });
      restorers.push(() => Object.defineProperty(target!, prop, desc));
      return;
    }
    target = Object.getPrototypeOf(target);
  }
};

const originalRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element) {
  noteRead("rect");
  return originalRect.call(this);
};
restorers.push(() => {
  Element.prototype.getBoundingClientRect = originalRect;
});
spyGetter(HTMLElement.prototype, "offsetHeight", "offset");
spyGetter(HTMLElement.prototype, "offsetWidth", "offset");
spyGetter(Element.prototype, "scrollWidth", "scroll");
spyGetter(Element.prototype, "clientWidth", "client");
const originalComputed = window.getComputedStyle;
window.getComputedStyle = function (
  this: Window,
  elt: Element,
  pseudoElt?: string | null,
) {
  noteRead("style");
  return originalComputed.call(this, elt, pseudoElt);
};
restorers.push(() => {
  window.getComputedStyle = originalComputed;
});

afterAll(() => {
  while (restorers.length) restorers.pop()?.();
});

const patched = new Set<HTMLElement>();
const patchWrites = (el: HTMLElement): void => {
  if (patched.has(el)) return;
  patched.add(el);
  Object.defineProperty(el, "style", {
    configurable: true,
    value: new Proxy(el.style, {
      set(target, prop, value) {
        noteWrite();
        return Reflect.set(target, prop, value);
      },
    }),
  });
  for (const method of ["add", "remove"] as const) {
    const original = el.classList[method].bind(el.classList);
    Object.defineProperty(el.classList, method, {
      configurable: true,
      value: (...tokens: string[]) => {
        if (tokens.some(Boolean)) noteWrite();
        return original(...tokens);
      },
    });
  }
};

const cleanups: (() => void)[] = [];
const cleanupFixture = (): void => {
  while (cleanups.length) cleanups.pop()?.();
  document.body.innerHTML = "";
  resetOps();
  patched.clear();
};
afterEach(cleanupFixture);

const count = (): Counts => ({
  rect: ops.filter(op => op === "rect").length,
  offset: ops.filter(op => op === "offset").length,
  style: ops.filter(op => op === "style").length,
  scroll: ops.filter(op => op === "scroll").length,
  client: ops.filter(op => op === "client").length,
  writes: ops.filter(op => op === "write").length,
  forced: forcedBatches,
});

const measure = (rows: number): Sample => {
  // Count from fixture creation through open/render, not only the re-pin scroll.
  resetOps();
  const items = Array.from({ length: rows }, (_, i) => ({
    value: `v${i}`,
    label: `Row ${i}`,
  }));
  const cell = document.createElement("div");
  const trigger = document.createElement("div");
  trigger.setAttribute("role", "combobox");
  cell.appendChild(trigger);
  document.body.appendChild(cell);
  const listbox = createListbox({
    trigger,
    items: () => items,
    selected: () => [],
    shape: {
      rowTag: "div",
      dataKey: "data-value",
      selectedClass: "is-selected",
      disabledAttr: "aria-disabled",
      activedescendant: "none",
      renderRow: item => {
        const row = document.createElement("div");
        row.textContent = item.label;
        return row;
      },
    },
    classes: {
      list: "probe-list",
      row: "probe-row",
      portal: "is-portalled",
      up: "is-up",
      open: "is-open",
    },
    surface: { onSurfaceChange: () => () => {} } as never,
    dismiss: { register: () => () => {}, id: "listbox-geometry-probe", rank: 1 },
    onRowActivate: () => {},
  });
  cleanups.push(() => listbox.destroy());
  const list = listbox.getList()!;
  patchWrites(list);
  for (const row of Array.from(list.children)) patchWrites(row as HTMLElement);
  listbox.open();
  const open = count();
  // The floating re-pin path calls positionList without re-rendering rows.
  resetOps();
  for (let i = 0; i < 3; i++) window.dispatchEvent(new Event("scroll"));
  resetOps();
  window.dispatchEvent(new Event("scroll"));
  const scroll = count();
  return { open, scroll };
};

describe("listbox geometry invariants", () => {
  it("reads the same number of layout boxes at 100 and 2000 rows", () => {
    const small = measure(100);
    cleanupFixture();
    const large = measure(2000);
    for (const phase of ["open", "scroll"] as const) {
      for (const channel of [
        "rect",
        "offset",
        "style",
        "scroll",
        "client",
        "writes",
      ] as const) {
        expect(
          large[phase][channel],
          `${phase}/${channel} must not grow with the row count`,
        ).toBe(small[phase][channel]);
      }
      expect(
        large[phase].forced,
        `${phase}/forced must not grow with the row count`,
      ).toBe(small[phase].forced);
      // One positionList pass reads four boxes (trigger, cell, list height,
      // list width) and two row heights. The ceiling leaves room for a small
      // refactor but still fails on an O(N) read (2000 extra reads at 2000
      // rows); the equality above is the structural invariant.
      expect(small[phase].rect).toBeLessThanOrEqual(8);
      expect(small[phase].offset).toBeLessThanOrEqual(4);
    }
  });

  it("keeps one write-then-read batch and no alternating thrash", () => {
    for (const rows of [100, 2000]) {
      const sample = rows === 100 ? measure(100) : measure(2000);
      expect(sample.scroll.writes).toBeGreaterThan(0);
      expect(sample.scroll.forced).toBeLessThanOrEqual(1);
      const firstRead = ops.findIndex(op => op !== "write");
      expect(firstRead).toBeGreaterThanOrEqual(0);
      expect(ops.slice(0, firstRead).filter(op => op === "write")).toHaveLength(0);
    }
  });
});
