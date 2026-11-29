import { describe, expect, it } from "vitest";
import {
  type RailEvent,
  type RailInteractionState,
  type RailRow,
  changedRailRowKeys,
  createRailInteractionState,
  deriveRailRowStates,
  reduceRailInteraction,
} from "#control/LayerControl/ui/listPanel/railState.js";

const row = (key: string, overrides: Partial<RailRow> = {}): RailRow => ({
  key,
  kind: "layer",
  parentKey: null,
  depth: 1,
  isLastSibling: true,
  hidden: false,
  draggable: true,
  foldable: false,
  ...overrides,
});

const applyEvents = (
  rows: readonly RailRow[],
  events: readonly RailEvent[],
  foldedKeys: Iterable<string> = [],
): RailInteractionState =>
  events.reduce(
    (state, event) => reduceRailInteraction(rows, state, event),
    createRailInteractionState(foldedKeys),
  );

const nestedRows: readonly RailRow[] = [
  row("role:overlay", { kind: "role", draggable: false }),
  row("group:g1", {
    kind: "group",
    depth: 1,
    isLastSibling: false,
    draggable: true,
    foldable: true,
  }),
  row("group:g2", {
    kind: "group",
    depth: 1,
    isLastSibling: true,
    draggable: true,
    foldable: true,
  }),
  row("layer:a", { parentKey: "group:g1", depth: 2, isLastSibling: true }),
  row("layer:b", { parentKey: "group:g1", depth: 2, isLastSibling: false }),
  row("layer:c", { parentKey: "group:g2", depth: 2, isLastSibling: true }),
];

describe("rail state reducer", () => {
  it("keeps root and member rest / hover / focus / panel-hover states equivalent to #1453", () => {
    const rows = [
      row("root"),
      row("member", { parentKey: "folder:f", depth: 2 }),
      row("folder:f", { kind: "folder", foldable: true }),
    ];
    const rest = deriveRailRowStates(rows, createRailInteractionState());
    expect(rest.get("root")).toMatchObject({
      interaction: "rest",
      grip: "hidden",
      tree: "absent",
    });
    expect(rest.get("member")).toMatchObject({
      interaction: "rest",
      grip: "hidden",
      tree: "shown",
    });

    const hover = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: "pointer-over", rowKey: "member" }]),
    );
    expect(hover.get("member")).toMatchObject({
      interaction: "hover",
      grip: "shown",
      tree: "hidden",
    });
    expect(hover.get("root")).toMatchObject({ interaction: "rest" });

    const focus = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: "focus-row", rowKey: "member" }]),
    );
    expect(focus.get("member")).toMatchObject({
      interaction: "focus",
      grip: "shown",
      tree: "hidden",
    });

    const panel = deriveRailRowStates(
      rows,
      applyEvents(rows, [
        { type: "pointer-over", rowKey: "member", panelOwnerKey: "member" },
      ]),
    );
    expect(panel.get("member")).toMatchObject({
      interaction: "rest",
      grip: "hidden",
      tree: "shown",
    });
  });

  it("preserves the row cursor while focus moves into an owned panel", () => {
    const rows = [row("root"), row("member", { parentKey: "folder:f", depth: 2 })];
    const state = applyEvents(rows, [
      { type: "focus-row", rowKey: "member" },
      { type: "focus-panel", ownerKey: "member" },
      { type: "pointer-over", rowKey: "member", panelOwnerKey: "member" },
    ]);
    const derived = deriveRailRowStates(rows, state);
    expect(state.focusedRowKey).toBe("member");
    expect(state.focusInsidePanelOwnerKey).toBe("member");
    expect(derived.get("member")).toMatchObject({
      interaction: "focus",
      grip: "shown",
      tree: "hidden",
    });
  });

  it("marks drag source and valid / invalid targets without waking ancestors", () => {
    const dragging = applyEvents(nestedRows, [
      { type: "drag-start", rowKey: "layer:a" },
      {
        type: "drag-over",
        target: { rowKey: "layer:b", zone: "before", allowed: true },
      },
    ]);
    const derived = deriveRailRowStates(nestedRows, dragging);
    expect(derived.get("layer:a")).toMatchObject({
      interaction: "drag-source",
      grip: "shown",
      tree: "hidden",
    });
    expect(derived.get("layer:b")).toMatchObject({
      interaction: "drop-valid",
      grip: "hidden",
      tree: "shown",
    });
    expect(derived.get("group:g1")).toMatchObject({
      interaction: "rest",
      grip: "hidden",
      tree: "absent",
    });

    const refused = reduceRailInteraction(nestedRows, dragging, {
      type: "drag-over",
      target: { rowKey: "layer:c", zone: "inside", allowed: false },
    });
    expect(deriveRailRowStates(nestedRows, refused).get("layer:c")).toMatchObject({
      interaction: "drop-invalid",
      grip: "hidden",
      tree: "shown",
    });
  });

  it("ignores drag start for a row without drag capability", () => {
    const rows = [row("read-only", { draggable: false })];
    const initial = createRailInteractionState();
    expect(
      reduceRailInteraction(rows, initial, { type: "drag-start", rowKey: "read-only" }),
    ).toBe(initial);
    const hovered = reduceRailInteraction(rows, initial, {
      type: "pointer-over",
      rowKey: "read-only",
    });
    expect(deriveRailRowStates(rows, hovered).get("read-only")).toMatchObject({
      interaction: "hover",
      grip: "absent",
    });
  });

  it("derives ancestor fold suppression and nearest folded ancestor", () => {
    const rows = [
      ...nestedRows,
      row("group:inner", {
        kind: "group",
        parentKey: "group:g1",
        depth: 2,
        isLastSibling: true,
        foldable: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        depth: 3,
        isLastSibling: true,
      }),
    ];
    const outerFolded = applyEvents(rows, [
      { type: "set-fold", rowKey: "group:g1", folded: true },
    ]);
    const derived = deriveRailRowStates(rows, outerFolded);
    expect(derived.get("group:g1")).toMatchObject({
      fold: "collapsed",
      hiddenByAncestor: null,
    });
    expect(derived.get("layer:a")).toMatchObject({
      interaction: "hidden",
      fold: "hidden",
      hiddenByAncestor: "group:g1",
    });
    expect(derived.get("layer:deep")).toMatchObject({
      interaction: "hidden",
      hiddenByAncestor: "group:g1",
    });

    const bothFolded = applyEvents(rows, [
      { type: "set-fold", rowKey: "group:g1", folded: true },
      { type: "set-fold", rowKey: "group:inner", folded: true },
    ]);
    expect(deriveRailRowStates(rows, bothFolded).get("layer:deep")).toMatchObject({
      hiddenByAncestor: "group:inner",
    });
  });

  it("ignores fold events for non-foldable rows", () => {
    const rows = [row("leaf")];
    const initial = createRailInteractionState();
    expect(
      reduceRailInteraction(rows, initial, {
        type: "set-fold",
        rowKey: "leaf",
        folded: true,
      }),
    ).toBe(initial);
  });

  it("builds a root-to-parent continuation mask for depth-two and depth-three rows", () => {
    const rows = [
      ...nestedRows,
      row("group:inner", {
        kind: "group",
        parentKey: "group:g1",
        depth: 2,
        isLastSibling: true,
        foldable: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        depth: 3,
        isLastSibling: true,
      }),
    ];
    const derived = deriveRailRowStates(rows, createRailInteractionState());
    expect(derived.get("layer:a")?.ancestorStems).toEqual([true]);
    expect(derived.get("layer:c")?.ancestorStems).toEqual([false]);
    expect(derived.get("layer:deep")?.ancestorStems).toEqual([true, false]);
    expect(derived.get("group:inner")?.ancestorStems).toEqual([true]);
  });

  it("keeps open panel owners raised and de-duplicates repeated opens", () => {
    const state = applyEvents(nestedRows, [
      { type: "panel-open", ownerKey: "group:g1" },
      { type: "panel-open", ownerKey: "group:g1" },
      { type: "panel-open", ownerKey: "layer:a" },
    ]);
    expect(state.openPanelOwners).toEqual(["group:g1", "layer:a"]);
    const derived = deriveRailRowStates(nestedRows, state);
    expect(derived.get("group:g1")?.raised).toBe(true);
    expect(derived.get("layer:a")?.raised).toBe(true);
    expect(derived.get("group:g2")?.raised).toBe(false);
    const closed = reduceRailInteraction(nestedRows, state, {
      type: "panel-close",
      ownerKey: "group:g1",
    });
    expect(closed.openPanelOwners).toEqual(["layer:a"]);
  });

  it("ignores stale row identities and never mutates its inputs", () => {
    const rows = nestedRows;
    const initial = createRailInteractionState(["group:g2"]);
    const snapshot = {
      ...initial,
      openPanelOwners: [...initial.openPanelOwners],
      foldedKeys: new Set(initial.foldedKeys),
    };
    expect(
      reduceRailInteraction(rows, initial, {
        type: "pointer-over",
        rowKey: "missing",
      }),
    ).toBe(initial);
    expect(
      reduceRailInteraction(rows, initial, {
        type: "drag-over",
        target: { rowKey: "missing", zone: "before", allowed: true },
      }),
    ).toBe(initial);
    const next = reduceRailInteraction(rows, initial, {
      type: "set-fold",
      rowKey: "group:g1",
      folded: true,
    });
    expect(initial).toEqual(snapshot);
    expect(next.foldedKeys).not.toBe(initial.foldedKeys);
    expect(next.foldedKeys.has("group:g1")).toBe(true);
  });

  it("dirty-diffs hover to at most two rows and drag to depth plus two", () => {
    const before = deriveRailRowStates(nestedRows, createRailInteractionState());
    const hovered = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [{ type: "pointer-over", rowKey: "layer:a" }]),
    );
    expect(changedRailRowKeys(before, hovered)).toEqual(["layer:a"]);

    const dragging = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [
        { type: "drag-start", rowKey: "layer:a" },
        {
          type: "drag-over",
          target: { rowKey: "layer:b", zone: "before", allowed: true },
        },
      ]),
    );
    expect(changedRailRowKeys(before, dragging)).toEqual(["layer:a", "layer:b"]);

    const deepRows = [
      ...nestedRows,
      row("group:inner", {
        kind: "group",
        parentKey: "group:g1",
        depth: 2,
        isLastSibling: true,
        foldable: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        depth: 3,
        isLastSibling: true,
      }),
    ];
    const deepBefore = deriveRailRowStates(deepRows, createRailInteractionState());
    const deepDrag = deriveRailRowStates(
      deepRows,
      applyEvents(deepRows, [
        { type: "drag-start", rowKey: "layer:deep" },
        {
          type: "drag-over",
          target: { rowKey: "layer:a", zone: "after", allowed: false },
        },
      ]),
    );
    expect(changedRailRowKeys(deepBefore, deepDrag).length).toBeLessThanOrEqual(5);
  });

  it("treats semantic hidden and ancestor hidden as non-painted rows", () => {
    const rows = [row("gone", { hidden: true }), ...nestedRows];
    const derived = deriveRailRowStates(rows, createRailInteractionState());
    expect(derived.get("gone")).toMatchObject({
      interaction: "hidden",
      fold: "hidden",
      grip: "absent",
      tree: "absent",
    });
  });
});
