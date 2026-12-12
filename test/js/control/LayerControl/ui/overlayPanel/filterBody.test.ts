// LayerUI filter body — the multi-condition tree renderer (AST write rules).
//
// The tree renderer is the panel's multi-condition surface: each leaf is one
// condition row (a reused renderBody), the connector flips the whole tree,
// and every commit flows back through the AST write rules:
//   0 leaves -> undefined (no filter)
//   1 leaf   -> the bare leaf (no wrapper)
//   N >= 2   -> { kind: and|or, children }
// These tests pin those rules and the wiring that drives them. The panel
// integration (open/write chain) lives in filter.test.ts; the core AST
// evaluator lives in core/layer/filter.test.ts.
import { describe, expect, it, vi } from "vitest";
import {
  type FilterBodyDeps,
  renderConditionTree,
} from "#control/LayerControl/ui/overlayPanel/filterBody.js";
import type { LayerFilter, LayerFilterModel } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { SLIDER_CLASS } from "#ui/index.js";

/** A range dimension with a small closed extent (matches the panel's shared
 *  "Range" caption contract; the field name is never a caption). */
const rangeDim = {
  kind: "range" as const,
  field: "magnitude",
  range: [0, 10] as readonly [number, number],
  step: 1,
};

/** A second range dimension so a distinct-field leaf resolves. */
const typeDim = {
  kind: "range" as const,
  field: "type",
  range: [0, 10] as readonly [number, number],
  step: 1,
};

/** A range leaf for `field` with the given extent. */
const leaf = (field: string, range: readonly [number, number] = [0, 10]) => ({
  kind: "atom" as const,
  field,
  op: "between" as const,
  range,
});

/** A committed AND tree of two distinct-field leaves. */
const andTree = (a: ReturnType<typeof leaf>, b: ReturnType<typeof leaf>) => ({
  kind: "and" as const,
  children: [a, b],
});

/** Minimal deps: the write bridge is the only thing the tests observe; the
 *  surface/overlay stand-ins match the row.test.ts inert contract. */
const makeDeps = (): { deps: FilterBodyDeps; write: ReturnType<typeof vi.fn> } => {
  const write = vi.fn();
  return {
    deps: {
      T: (key: string) => key,
      write,
      selectField: vi.fn(),
      formatCount: (n: number) => String(n),
      formatValue: (n: number) => String(n),
      surface: {},
      overlay: { id: "filter", rank: 900, register: () => () => {} },
    },
    write,
  };
};

/** A model with one range dimension and a committed filter. */
const model = (
  filter: LayerFilter,
  dimensions: LayerFilterModel["dimensions"] = [rangeDim],
): LayerFilterModel => ({ dimensions, filter, kept: 0, total: 10 });

/** The rows the tree renderer produced, in DOM order. */
const conditionRows = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(".foliplus-filter-condition"));

/** The connector row(s) between conditions. */
const connectorRows = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(".foliplus-filter-connector-row"));

/** The remove button of the Nth condition row (0-based). */
const removeButton = (root: HTMLElement, i: number): HTMLButtonElement => {
  const row = conditionRows(root)[i];
  return row.querySelector<HTMLButtonElement>(".foliplus-filter-condition-remove")!;
};

/** The add-condition panel button. */
const addButton = (root: HTMLElement): HTMLButtonElement =>
  root.querySelector<HTMLButtonElement>(".foliplus-filter-add")!;

describe("renderConditionTree (multi-condition tree)", () => {
  it("renders one condition row per leaf", () => {
    const { deps } = makeDeps();
    const body = renderConditionTree(
      model(andTree(leaf("magnitude"), leaf("type"))),
      deps,
    );
    expect(conditionRows(body.root)).toHaveLength(2);
  });

  it("AND tree written on 2 conditions", () => {
    // Deleting the AND write branch (writeLeaves for N>=2) must red: a leaf
    // edit on a 2-leaf tree commits {kind:"and", children:[a', b]}.
    // The pointer recipe (jsdom 0x0 rects) is the shared slider.test.ts trick.
    const { deps, write } = makeDeps();
    const a = leaf("magnitude", [2, 5]);
    const b = leaf("type");
    const body = renderConditionTree(model(andTree(a, b), [rangeDim, typeDim]), deps);
    // The slider's pointer capture needs a real document position.
    document.body.appendChild(body.root);
    try {
    const host = body.root.querySelector<HTMLElement>(
      `.${CONST.CLASSES.FILTER_SLIDER}`,
    )!;
    const track = host.querySelector<HTMLElement>(`.${SLIDER_CLASS.TRACK}`)!;
    track.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 100,
        height: 14,
        right: 100,
        bottom: 14,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const pointer = (type: string, clientX: number): PointerEvent =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY: 7,
        button: 0,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      });
    // The first leaf is magnitude [2,5]; drag the lower thumb off its
    // current 2 so the committed tree rewrites the children (AND write).
    track.dispatchEvent(pointer("pointerdown", 10));
    track.dispatchEvent(pointer("pointermove", 30));
    track.dispatchEvent(pointer("pointerup", 30));
    expect(write).toHaveBeenCalled();
    const last = write.mock.calls.at(-1)![0] as { kind: string; children: unknown[] };
    expect(last.kind).toBe("and");
    expect(last.children).toHaveLength(2);
    expect(last.children[0]).toEqual(expect.objectContaining({ field: "magnitude" }));
    } finally {
      body.root.remove();
    }
  });

  it("OR toggle rewrites tree", () => {
    // Deleting the connector toggle branch must red: clicking OR flips the
    // top-level kind and rewrites the same children as {kind:"or"}.
    const { deps, write } = makeDeps();
    const a = leaf("magnitude", [2, 5]);
    const b = leaf("type");
    const body = renderConditionTree(model(andTree(a, b)), deps);
    const or = body.root.querySelector<HTMLButtonElement>(
      ".foliplus-filter-connector[aria-pressed=\"false\"]",
    )!;
    or.click();
    expect(write).toHaveBeenCalledWith({ kind: "or", children: [a, b] });
  });

  it("delete condition removes atom from children", () => {
    // Deleting the [×] handler must red: removing the 2nd of 3 leaves writes
    // {kind:"and", children:[a, c]} (the 2nd child dropped).
    const { deps, write } = makeDeps();
    const a = leaf("magnitude", [0, 5]);
    const b = leaf("type");
    const c = leaf("magnitude2", [3, 8]);
    const body = renderConditionTree(
      model({ kind: "and", children: [a, b, c] }),
      deps,
    );
    removeButton(body.root, 1).click();
    expect(write).toHaveBeenCalledWith({ kind: "and", children: [a, c] });
  });

  it("empty conditions write undefined", () => {
    // Deleting the empty branch (writeLeaves for 0 leaves) must red: removing
    // the only leaf commits undefined (no filter).
    const { deps, write } = makeDeps();
    const body = renderConditionTree(model(leaf("magnitude")), deps);
    removeButton(body.root, 0).click();
    expect(write).toHaveBeenCalledWith(undefined);
  });

  it("single condition writes bare atom (no wrapper)", () => {
    // Deleting the single-cond branch (writeLeaves for 1 leaf) must red:
    // removing one of two leaves commits the bare atom, not
    // {kind:"and", children:[a]}.
    const { deps, write } = makeDeps();
    const a = leaf("magnitude", [0, 5]);
    const b = leaf("type");
    const body = renderConditionTree(model(andTree(a, b)), deps);
    removeButton(body.root, 1).click();
    expect(write).toHaveBeenCalledWith(a);
  });

  it("add condition appends default atom", () => {
    // Deleting the [+ Add] branch must red: appending a default leaf to a
    // 1-leaf tree commits {kind:"and", children:[a, default]}.
    const { deps, write } = makeDeps();
    const a = leaf("magnitude", [0, 5]);
    const body = renderConditionTree(model(a), deps);
    addButton(body.root).click();
    // The default leaf for the first (only) dimension is the full-extent atom.
    const def = { kind: "atom", field: "magnitude", op: "between", range: [0, 10] };
    expect(write).toHaveBeenCalledWith({ kind: "and", children: [a, def] });
  });

  it("empty tree renders the no-conditions placeholder", () => {
    const { deps } = makeDeps();
    const body = renderConditionTree(model(undefined), deps);
    expect(body.root.querySelector(".foliplus-filter-no-conditions")).not.toBeNull();
    expect(conditionRows(body.root)).toHaveLength(0);
  });

  it("legacy single-atom persistence loads as a single row (no connector)", () => {
    // A persisted single atom (pre-multi-condition record) must render as one
    // condition row with no connector — the v1 shape stays byte-compatible.
    const { deps } = makeDeps();
    const body = renderConditionTree(model(leaf("magnitude", [2, 5])), deps);
    expect(conditionRows(body.root)).toHaveLength(1);
    expect(connectorRows(body.root)).toHaveLength(0);
  });
});
