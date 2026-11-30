// test/js/ui/listbox.geometry — positionList keeps geometry reads constant in row count.
import { createListbox } from "#ui/index.js";
import { afterEach, describe, expect, it } from "vitest";

type GeometryOp = "rect" | "offset";

const ops: (GeometryOp | "write")[] = [];
let dirty = false;
let forcedBatches = 0;

const noteRead = (kind: GeometryOp): void => {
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

const originalRect = Element.prototype.getBoundingClientRect;
const offsetDesc = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetHeight",
)!;
Element.prototype.getBoundingClientRect = function (this: Element) {
  noteRead("rect");
  return originalRect.call(this);
};
Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
  configurable: true,
  get(this: HTMLElement) {
    noteRead("offset");
    return offsetDesc.get!.call(this);
  },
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
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  document.body.innerHTML = "";
  ops.length = 0;
  dirty = false;
  forcedBatches = 0;
  patched.clear();
});

type Sample = { rect: number; offset: number; writes: number; forced: number };

const measure = (rows: number): Sample => {
  const items = Array.from({ length: rows }, (_, i) => ({
    value: "v" + i,
    label: "Row " + i,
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
      dataKey: "data-listbox-row",
      selectedClass: "is-selected",
      disabledAttr: "aria-disabled",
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
  });
  cleanups.push(() => listbox.destroy());
  const list = listbox.getList()!;
  patchWrites(list);
  for (const row of Array.from(list.children)) patchWrites(row as HTMLElement);
  listbox.open();
  // The floating re-pin path calls positionList without re-rendering rows.
  for (let i = 0; i < 3; i++) window.dispatchEvent(new Event("scroll"));
  ops.length = 0;
  dirty = false;
  forcedBatches = 0;
  window.dispatchEvent(new Event("scroll"));
  return {
    rect: ops.filter(op => op === "rect").length,
    offset: ops.filter(op => op === "offset").length,
    writes: ops.filter(op => op === "write").length,
    forced: forcedBatches,
  };
};

describe("listbox geometry invariants", () => {
  it("reads the same number of geometry boxes at 100 and 2000 rows", () => {
    const small = measure(100);
    document.body.innerHTML = "";
    while (cleanups.length) cleanups.pop()?.();
    patched.clear();
    const large = measure(2000);
    expect(large.rect).toBe(small.rect);
    expect(large.offset).toBe(small.offset);
    expect(large.rect).toBe(4);
    expect(large.offset).toBe(2);
  });

  it("keeps one write-then-read batch and no alternating thrash", () => {
    for (const rows of [100, 2000]) {
      ops.length = 0;
      dirty = false;
      forcedBatches = 0;
      const sample = rows === 100 ? measure(100) : measure(2000);
      expect(sample.forced).toBeLessThanOrEqual(1);
      expect(sample.forced).toBe(1);
      const firstRead = ops.findIndex(op => op !== "write");
      expect(firstRead).toBeGreaterThanOrEqual(0);
      expect(ops.slice(0, firstRead).filter(op => op === "write")).toHaveLength(0);
    }
  });
});
