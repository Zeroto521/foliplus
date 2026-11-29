// test/js/control/LayerControl/ui/overlayPanel/filter.multicondition — RED-first death tests for the
// multi-condition identity/shape/token core. Imports the not-yet-existing module on purpose:
// PR-2 adds `filterCondition.ts` beside the panel and turns these green without weakening a test.
import { findItem, initFixture } from "../fixture.js";
import { makeOwner, mkPointLayer } from "./filter.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Panel-level negative death test: an owner that does not opt into multiCondition
// renders exactly the old single-body DOM (no connector, Add or Remove chrome).
// The import exists today; the assertion is the byte-identical contract the
// panel must keep while the multi-condition view is added.
import { filterKey } from "#core/layer/filter.js";
import type {
  FilterDimension,
  LayerFilter,
  LayerFilterModel,
} from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { openFilterPanel } from "#control/LayerControl/ui/overlayPanel/filter.js";
import {
  composeFilter,
  conditionsShapeKey,
  deriveConditions,
  dimensionShapeKey,
  selectCondition,
} from "#control/LayerControl/ui/overlayPanel/filterCondition.js";

const num = (field: string): FilterDimension => ({
  kind: "range",
  field,
  range: [0, 100],
  step: 1,
});
const atom = (field: string, lo: number, hi: number): NonNullable<LayerFilter> => ({
  kind: "atom",
  field,
  op: "between",
  range: [lo, hi],
});
const model = (
  filter: LayerFilter | undefined,
  dims: FilterDimension[] = [num("a"), num("b")],
): LayerFilterModel => ({
  dimensions: dims,
  filter,
  kept: 1,
  total: 2,
});

describe("multi-condition identity and shape core", () => {
  it("bare atom is root path [] and absent is placeholder [0]", () => {
    expect(deriveConditions(model(atom("a", 1, 2))).conditions).toEqual([
      { path: [], field: "a", value: atom("a", 1, 2) },
    ]);
    expect(deriveConditions(model(undefined)).conditions).toEqual([
      { path: [0], field: "a", value: undefined },
    ]);
  });

  it("two atoms with the SAME field keep distinct [0]/[1] paths", () => {
    const tree: LayerFilter = {
      kind: "and",
      children: [atom("a", 1, 2), atom("a", 3, 4)],
    };
    const conditions = deriveConditions(model(tree)).conditions;
    expect(conditions.map(c => c.path)).toEqual([[0], [1]]);
    const next = selectCondition(tree, [1], atom("a", 5, 6));
    expect(next).toEqual({ kind: "and", children: [atom("a", 1, 2), atom("a", 5, 6)] });
  });

  it("nested and/or is one opaque top-level child, never expanded or lost", () => {
    const nested: LayerFilter = {
      kind: "or",
      children: [atom("a", 1, 2), atom("b", 3, 4)],
    };
    const tree: LayerFilter = { kind: "and", children: [nested, atom("a", 5, 6)] };
    const { conditions } = deriveConditions(model(tree));
    expect(conditions).toHaveLength(2);
    expect(conditions[0]).toMatchObject({ path: [0], opaque: true });
    const next = selectCondition(tree, [1], atom("b", 7, 8));
    expect(next).toEqual({ kind: "and", children: [nested, atom("b", 7, 8)] });
  });

  it("selectCondition with an out-of-range path returns undefined (no throw)", () => {
    const tree: LayerFilter = { kind: "and", children: [atom("a", 1, 2)] };
    expect(selectCondition(tree, [7], atom("b", 1, 2))).toBeUndefined();
  });

  it("toggleCombiner changes only kind; compose replaces exactly one child", () => {
    const tree: LayerFilter = {
      kind: "and",
      children: [atom("a", 1, 2), atom("b", 3, 4)],
    };
    expect(composeFilter(tree, "or")).toEqual({
      kind: "or",
      children: [atom("a", 1, 2), atom("b", 3, 4)],
    });
    const next = selectCondition(tree, [0], atom("a", 9, 10));
    expect(next).toEqual({
      kind: "and",
      children: [atom("a", 9, 10), atom("b", 3, 4)],
    });
  });

  it("conditionsShapeKey includes path identity, field and filter shape", () => {
    const one = deriveConditions(
      model({ kind: "and", children: [atom("a", 1, 2), atom("b", 3, 4)] }),
    ).conditions;
    const two = deriveConditions(
      model({ kind: "and", children: [atom("b", 3, 4), atom("a", 1, 2)] }),
    ).conditions;
    expect(conditionsShapeKey(one)).not.toBe(conditionsShapeKey(two));
    const same = deriveConditions(
      model({ kind: "and", children: [atom("a", 1, 2), atom("b", 3, 4)] }),
    ).conditions;
    expect(conditionsShapeKey(same)).toBe(conditionsShapeKey(one));
    expect(filterKey(atom("a", 1, 2))).toBe(filterKey(atom("a", 1, 2)));
  });

  it("dimensionShapeKey is a cheap structural key with full enum option fingerprint", () => {
    expect(dimensionShapeKey(num("a"))).toBe("range:a:0:100:1");
    const enumA: FilterDimension = {
      kind: "enum",
      field: "kind",
      options: Array.from({ length: 10 }, (_, i) => ({
        value: `v${i}`,
        label: `L${i}`,
      })),
    };
    const enumB: FilterDimension = {
      ...enumA,
      options: [...enumA.options.slice(0, 9), { value: "v9", label: "CHANGED" }],
    };
    expect(dimensionShapeKey(enumA)).not.toBe(dimensionShapeKey(enumB));
  });
});

describe("absent multiCondition is byte-identical", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = initFixture());
    manager.registerLayer({
      id: "single",
      name: "Points",
      role: "overlay",
      layer: mkPointLayer([
        { lat: 26.08, lng: 119.3, v: 10 },
        { lat: 26.09, lng: 119.31, v: 20 },
      ]) as L.Layer,
      filterProvider: makeOwner([10, 20]).filterProvider,
      filterSetter: makeOwner([10, 20]).filterSetter,
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("renders a single body with no multi-condition chrome", () => {
    const item = findItem(ui, "single");
    openFilterPanel(ui, item);
    const panel = document.querySelector(".foliplus-layer-filter-panel") as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll("[data-filter-field]")).toHaveLength(1);
    expect(panel.querySelector("[role=radiogroup]")).toBeNull();
    expect(panel.textContent).not.toContain("add_condition");
    expect(panel.textContent).not.toContain("remove_condition");
  });
});

// PR-2 panel-level death test: a multiCondition owner gets one path-addressed
// body per top-level child, a combiner and an Add control. Every row is
// re-derived from the committed AST, never kept as a second source of truth.
describe("multiCondition panel wiring", () => {
  it("renders one body per top-level child plus combiner and Add", () => {
    const { manager, ui } = initFixture();
    const owner = makeOwner([10, 20, 30]);
    const tree: NonNullable<LayerFilter> = {
      kind: "and",
      children: [
        { kind: "atom", field: "v", op: "between", range: [10, 15] },
        { kind: "atom", field: "v", op: "between", range: [20, 25] },
      ],
    };
    const dim: FilterDimension = {
      kind: "range",
      field: "v",
      range: [0, 100],
      step: 1,
    };
    owner.filterProvider = () => ({
      dimensions: [dim],
      filter: tree,
      kept: 2,
      total: 3,
      multiCondition: true,
      combiner: "and",
    });
    manager.registerLayer({
      id: "multi",
      name: "Multi",
      role: "overlay",
      layer: mkPointLayer([
        { lat: 26.08, lng: 119.3, v: 10 },
        { lat: 26.09, lng: 119.31, v: 20 },
      ]) as L.Layer,
      filterProvider: owner.filterProvider,
      filterSetter: owner.filterSetter,
    });
    const item = findItem(ui, "multi");
    openFilterPanel(ui, item);
    const panel = document.querySelector(".foliplus-layer-filter-panel") as HTMLElement;
    expect(
      deriveConditions({ filter: tree, dimensions: [dim] }).conditions,
    ).toHaveLength(2);
    expect(panel.querySelectorAll("[data-filter-field]")).toHaveLength(2);
    expect(panel.querySelector("[role=radiogroup]")).not.toBeNull();
    expect(panel.textContent).toContain("add_condition");
    document.body.innerHTML = "";
  });
});
