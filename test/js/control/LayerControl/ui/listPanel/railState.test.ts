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
import {
  RAIL_ATTRIBUTE,
  RAIL_DROP_REJECTION,
  RAIL_DROP_STATE,
  RAIL_DROP_ZONE,
  RAIL_EVENT,
  RAIL_FOLD,
  RAIL_INTERACTION,
  RAIL_OCCUPANT,
  RAIL_PUSH,
  ROW_KIND,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";

const row = (key: string, overrides: Partial<RailRow> = {}): RailRow => ({
  key,
  kind: ROW_KIND.LAYER,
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
  row("role:overlay", { kind: ROW_KIND.ROLE, draggable: false }),
  row("group:g1", {
    kind: ROW_KIND.GROUP,
    depth: 1,
    isLastSibling: false,
    draggable: true,
    foldable: true,
  }),
  row("group:g2", {
    kind: ROW_KIND.GROUP,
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
      row("folder:f", { kind: ROW_KIND.FOLDER, foldable: true }),
    ];
    const rest = deriveRailRowStates(rows, createRailInteractionState());
    expect(rest.get("root")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.ABSENT,
    });
    expect(rest.get("member")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });

    const hover = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: RAIL_EVENT.POINTER_OVER, rowKey: "member" }]),
    );
    expect(hover.get("member")).toMatchObject({
      interaction: RAIL_INTERACTION.HOVER,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });
    expect(hover.get("root")).toMatchObject({ interaction: RAIL_INTERACTION.REST });

    const focus = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: RAIL_EVENT.FOCUS_ROW, rowKey: "member" }]),
    );
    expect(focus.get("member")).toMatchObject({
      interaction: RAIL_INTERACTION.FOCUS,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });

    const panel = deriveRailRowStates(
      rows,
      applyEvents(rows, [
        { type: RAIL_EVENT.POINTER_OVER, rowKey: "member", panelOwnerKey: "member" },
      ]),
    );
    expect(panel.get("member")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
  });

  it("preserves the row cursor while focus moves into an owned panel", () => {
    const rows = [row("root"), row("member", { parentKey: "folder:f", depth: 2 })];
    const state = applyEvents(rows, [
      { type: RAIL_EVENT.FOCUS_ROW, rowKey: "member" },
      { type: RAIL_EVENT.FOCUS_PANEL, ownerKey: "member" },
      { type: RAIL_EVENT.POINTER_OVER, rowKey: "member", panelOwnerKey: "member" },
    ]);
    const derived = deriveRailRowStates(rows, state);
    expect(state.focusedRowKey).toBe("member");
    expect(state.focusInsidePanelOwnerKey).toBe("member");
    expect(derived.get("member")).toMatchObject({
      interaction: RAIL_INTERACTION.FOCUS,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });
  });

  it("marks drag source and valid / invalid targets without waking ancestors", () => {
    const dragging = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
      {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
      },
    ]);
    const derived = deriveRailRowStates(nestedRows, dragging);
    expect(derived.get("layer:a")).toMatchObject({
      interaction: RAIL_INTERACTION.DRAG_SOURCE,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });
    expect(derived.get("layer:b")).toMatchObject({
      interaction: RAIL_INTERACTION.DROP_VALID,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
    expect(derived.get("group:g1")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.ABSENT,
    });

    // A command refusal is a painted invalid target on a legal sibling
    // sequence. Structurally illegal targets are cleared, not painted.
    const refused = reduceRailInteraction(nestedRows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, allowed: false },
    });
    expect(deriveRailRowStates(nestedRows, refused).get("layer:b")).toMatchObject({
      interaction: RAIL_INTERACTION.DROP_INVALID,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
  });

  it("ignores drag start for a row without drag capability", () => {
    const rows = [row("read-only", { draggable: false })];
    const initial = createRailInteractionState();
    expect(
      reduceRailInteraction(rows, initial, {
        type: RAIL_EVENT.DRAG_START,
        rowKey: "read-only",
      }),
    ).toBe(initial);
    const hovered = reduceRailInteraction(rows, initial, {
      type: RAIL_EVENT.POINTER_OVER,
      rowKey: "read-only",
    });
    expect(deriveRailRowStates(rows, hovered).get("read-only")).toMatchObject({
      interaction: RAIL_INTERACTION.HOVER,
      grip: RAIL_OCCUPANT.ABSENT,
    });
  });

  it("derives ancestor fold suppression and nearest folded ancestor", () => {
    const rows = [
      ...nestedRows,
      row("group:inner", {
        kind: ROW_KIND.GROUP,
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
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", folded: true },
    ]);
    const derived = deriveRailRowStates(rows, outerFolded);
    expect(derived.get("group:g1")).toMatchObject({
      fold: RAIL_FOLD.COLLAPSED,
      hiddenByAncestor: null,
    });
    expect(derived.get("layer:a")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      fold: RAIL_FOLD.HIDDEN,
      hiddenByAncestor: "group:g1",
    });
    expect(derived.get("layer:deep")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      hiddenByAncestor: "group:g1",
    });

    const bothFolded = applyEvents(rows, [
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", folded: true },
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:inner", folded: true },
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
        type: RAIL_EVENT.SET_FOLD,
        rowKey: "leaf",
        folded: true,
      }),
    ).toBe(initial);
  });

  it("builds a root-to-parent continuation mask for depth-two and depth-three rows", () => {
    const rows = [
      ...nestedRows,
      row("group:inner", {
        kind: ROW_KIND.GROUP,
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
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "group:g1" },
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "group:g1" },
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "layer:a" },
    ]);
    expect(state.openPanelOwners).toEqual(["group:g1", "layer:a"]);
    const derived = deriveRailRowStates(nestedRows, state);
    expect(derived.get("group:g1")?.raised).toBe(true);
    expect(derived.get("layer:a")?.raised).toBe(true);
    expect(derived.get("group:g2")?.raised).toBe(false);
    const closed = reduceRailInteraction(nestedRows, state, {
      type: RAIL_EVENT.PANEL_CLOSE,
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
        type: RAIL_EVENT.POINTER_OVER,
        rowKey: "missing",
      }),
    ).toBe(initial);
    expect(
      reduceRailInteraction(rows, initial, {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "missing", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
      }),
    ).toBe(initial);
    const next = reduceRailInteraction(rows, initial, {
      type: RAIL_EVENT.SET_FOLD,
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
      applyEvents(nestedRows, [{ type: RAIL_EVENT.POINTER_OVER, rowKey: "layer:a" }]),
    );
    expect(changedRailRowKeys(before, hovered)).toEqual(["layer:a"]);

    const dragging = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [
        { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
        {
          type: RAIL_EVENT.DRAG_OVER,
          target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
        },
      ]),
    );
    expect(changedRailRowKeys(before, dragging)).toEqual(["layer:a", "layer:b"]);

    const deepRows = [
      ...nestedRows,
      row("group:inner", {
        kind: ROW_KIND.GROUP,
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
        { type: RAIL_EVENT.DRAG_START, rowKey: "layer:deep" },
        {
          type: RAIL_EVENT.DRAG_OVER,
          target: { rowKey: "layer:a", zone: RAIL_DROP_ZONE.AFTER, allowed: false },
        },
      ]),
    );
    expect(changedRailRowKeys(deepBefore, deepDrag).length).toBeLessThanOrEqual(5);
  });

  it("treats semantic hidden and ancestor hidden as non-painted rows", () => {
    const rows = [row("gone", { hidden: true }), ...nestedRows];
    const derived = deriveRailRowStates(rows, createRailInteractionState());
    expect(derived.get("gone")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      fold: RAIL_FOLD.HIDDEN,
      grip: RAIL_OCCUPANT.ABSENT,
      tree: RAIL_OCCUPANT.ABSENT,
    });
  });

  it("matches the #1453 four-state matrix for root and member rows", () => {
    const rows = [
      row("root"),
      row("member", { parentKey: "folder:f", depth: 2 }),
      row("folder:f", { kind: ROW_KIND.FOLDER, foldable: true }),
    ];
    const rootStates = {
      rest: deriveRailRowStates(rows, createRailInteractionState()).get("root"),
      hover: deriveRailRowStates(
        rows,
        applyEvents(rows, [{ type: RAIL_EVENT.POINTER_OVER, rowKey: "root" }]),
      ).get("root"),
      focus: deriveRailRowStates(
        rows,
        applyEvents(rows, [{ type: RAIL_EVENT.FOCUS_ROW, rowKey: "root" }]),
      ).get("root"),
      panelHover: deriveRailRowStates(
        rows,
        applyEvents(rows, [
          {
            type: RAIL_EVENT.POINTER_OVER,
            rowKey: "root",
            panelOwnerKey: "root",
          },
        ]),
      ).get("root"),
    };
    expect(rootStates.rest).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.ABSENT,
    });
    expect(rootStates.hover).toMatchObject({
      interaction: RAIL_INTERACTION.HOVER,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.ABSENT,
    });
    expect(rootStates.focus).toMatchObject({
      interaction: RAIL_INTERACTION.FOCUS,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.ABSENT,
    });
    expect(rootStates.panelHover).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.ABSENT,
    });

    const memberStates = {
      rest: deriveRailRowStates(rows, createRailInteractionState()).get("member"),
      hover: deriveRailRowStates(
        rows,
        applyEvents(rows, [{ type: RAIL_EVENT.POINTER_OVER, rowKey: "member" }]),
      ).get("member"),
      focus: deriveRailRowStates(
        rows,
        applyEvents(rows, [{ type: RAIL_EVENT.FOCUS_ROW, rowKey: "member" }]),
      ).get("member"),
      panelHover: deriveRailRowStates(
        rows,
        applyEvents(rows, [
          {
            type: RAIL_EVENT.POINTER_OVER,
            rowKey: "member",
            panelOwnerKey: "member",
          },
        ]),
      ).get("member"),
    };
    expect(memberStates.rest).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
    expect(memberStates.hover).toMatchObject({
      interaction: RAIL_INTERACTION.HOVER,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });
    expect(memberStates.focus).toMatchObject({
      interaction: RAIL_INTERACTION.FOCUS,
      grip: RAIL_OCCUPANT.SHOWN,
      tree: RAIL_OCCUPANT.HIDDEN,
    });
    expect(memberStates.panelHover).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
  });

  it("keeps nested rows as their node kind and folds by container identity", () => {
    const rows = [
      row("group:g", { kind: ROW_KIND.GROUP, foldable: true }),
      row("folder:f", { kind: ROW_KIND.FOLDER, foldable: true }),
      row("layer:group-child", {
        parentKey: "group:g",
        depth: 2,
        isLastSibling: true,
      }),
      row("layer:folder-child", {
        parentKey: "folder:f",
        depth: 2,
        isLastSibling: true,
      }),
    ];
    expect(rows[2]?.kind).toBe(ROW_KIND.LAYER);
    expect(rows[3]?.kind).toBe(ROW_KIND.LAYER);
    expect(rows[2]?.parentKey).not.toBe(rows[3]?.parentKey);

    const groupFolded = deriveRailRowStates(
      rows,
      applyEvents(rows, [
        { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g", folded: true },
      ]),
    );
    expect(groupFolded.get("layer:group-child")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      hiddenByAncestor: "group:g",
    });
    expect(groupFolded.get("layer:folder-child")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      hiddenByAncestor: null,
    });

    const folderFolded = deriveRailRowStates(
      rows,
      applyEvents(rows, [
        { type: RAIL_EVENT.SET_FOLD, rowKey: "folder:f", folded: true },
      ]),
    );
    expect(folderFolded.get("layer:folder-child")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      hiddenByAncestor: "folder:f",
    });
    expect(folderFolded.get("layer:group-child")).toMatchObject({
      interaction: RAIL_INTERACTION.REST,
      hiddenByAncestor: null,
    });
  });

  it("keeps the insertion-gap attribute and state vocabulary aligned with #1365", () => {
    expect(RAIL_ATTRIBUTE.DROP).toBe("data-foliplus-drop");
    expect(RAIL_ATTRIBUTE.PUSH).toBe("data-foliplus-push");
    expect(RAIL_ATTRIBUTE.DRAG_FOLDED).toBe("data-foliplus-drag-folded");
    expect(RAIL_DROP_STATE).toEqual({
      SOURCE: "source",
      BEFORE: "before",
      AFTER: "after",
      JOIN: "join",
      REFUSE: "refuse",
    });
    expect(RAIL_PUSH).toEqual({ TOP: "top", BOTTOM: "bottom" });
  });

  it("clears self, descendant and cross-container drop targets in the reducer", () => {
    const dragging = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
    ]);
    const over = (
      rowKey: string,
      zone: (typeof RAIL_DROP_ZONE)[keyof typeof RAIL_DROP_ZONE],
    ) =>
      reduceRailInteraction(nestedRows, dragging, {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey, zone, allowed: true },
      });
    const self = over("layer:a", RAIL_DROP_ZONE.BEFORE);
    expect(self.dropTarget).toBeNull();
    expect(self.dropRejection).toBe(RAIL_DROP_REJECTION.SELF);
    const ancestor = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "group:g1" },
    ]);
    const descendant = reduceRailInteraction(nestedRows, ancestor, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:a", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
    });
    expect(descendant.dropRejection).toBe(RAIL_DROP_REJECTION.DESCENDANT);
    expect(over("group:g1", RAIL_DROP_ZONE.INSIDE).dropRejection).toBe(
      RAIL_DROP_REJECTION.CAPABILITY,
    );
    const cross = over("layer:c", RAIL_DROP_ZONE.BEFORE);
    expect(cross.dropTarget).toBeNull();
    expect(cross.dropRejection).toBe(RAIL_DROP_REJECTION.CROSS_CONTAINER);
    expect(over("group:g2", RAIL_DROP_ZONE.INSIDE).dropRejection).toBe(
      RAIL_DROP_REJECTION.CROSS_CONTAINER,
    );
    expect(over("layer:b", RAIL_DROP_ZONE.AFTER).dropTarget).toEqual({
      rowKey: "layer:b",
      zone: RAIL_DROP_ZONE.AFTER,
      allowed: true,
    });
  });

  it("never paints a gap on an ancestor-hidden row", () => {
    const dragging = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", folded: true },
    ]);
    const target = reduceRailInteraction(nestedRows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
    });
    expect(target.dropTarget).toBeNull();
    expect(target.dropRejection).toBe(RAIL_DROP_REJECTION.HIDDEN);
    expect(deriveRailRowStates(nestedRows, target).get("layer:b")).toMatchObject({
      interaction: RAIL_INTERACTION.HIDDEN,
      hiddenByAncestor: "group:g1",
    });
  });

  it("derives drag-folded children from the drag source instead of DOM writes", () => {
    const rows = [
      row("folder:f", { kind: ROW_KIND.FOLDER, foldable: true }),
      row("layer:a", { parentKey: "folder:f", depth: 2 }),
      row("layer:b", { parentKey: "folder:f", depth: 2 }),
    ];
    const rest = deriveRailRowStates(rows, createRailInteractionState());
    const dragging = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: RAIL_EVENT.DRAG_START, rowKey: "folder:f" }]),
    );
    expect(rest.get("layer:a")?.dragFolded).toBe(false);
    expect(dragging.get("layer:a")?.dragFolded).toBe(true);
    expect(dragging.get("layer:b")?.dragFolded).toBe(true);
    expect(changedRailRowKeys(rest, dragging)).toEqual([
      "folder:f",
      "layer:a",
      "layer:b",
    ]);
    const ended = deriveRailRowStates(
      rows,
      applyEvents(rows, [
        { type: RAIL_EVENT.DRAG_START, rowKey: "folder:f" },
        { type: RAIL_EVENT.DRAG_END },
      ]),
    );
    expect(ended.get("layer:a")?.dragFolded).toBe(false);
  });

  it("clears a drop target without ending the drag session", () => {
    const rows = [row("layer:a"), row("layer:b")];
    const dragging = applyEvents(rows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
      {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, allowed: true },
      },
    ]);
    const cleared = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_CLEAR,
    });
    expect(cleared.draggedRowKey).toBe("layer:a");
    expect(cleared.dropTarget).toBeNull();
  });
});
