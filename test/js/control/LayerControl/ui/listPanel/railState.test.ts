import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ORDER_KIND_DESCRIPTOR } from "#core/layer/index.js";
import {
  type RailEvent,
  type RailInteractionState,
  type RailRow,
  type RailRowState,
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
  type RailDropZone,
  railCanContain,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";

const row = (key: string, overrides: Partial<RailRow> = {}): RailRow => {
  const kind = overrides.kind ?? ROW_KIND.LAYER;
  return {
    key,
    kind,
    parentKey: null,
    foldAncestorKeys: overrides.parentKey ? [overrides.parentKey] : [],
    depth: 1,
    isLastSibling: true,
    isHidden: false,
    isDraggable: true,
    canFold: false,
    // Production fills this from the one derivation; a fixture that overrides it
    // is testing the consumer, not the derivation.
    canContain: railCanContain(kind),
    ...overrides,
  };
};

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
  row("role:overlay", { kind: ROW_KIND.ROLE, isDraggable: false }),
  row("group:g1", {
    kind: ROW_KIND.GROUP,
    depth: 1,
    isLastSibling: false,
    isDraggable: true,
    canFold: true,
  }),
  row("group:g2", {
    kind: ROW_KIND.GROUP,
    depth: 1,
    isLastSibling: true,
    isDraggable: true,
    canFold: true,
  }),
  row("layer:a", { parentKey: "group:g1", depth: 2, isLastSibling: true }),
  row("layer:b", { parentKey: "group:g1", depth: 2, isLastSibling: false }),
  row("layer:c", { parentKey: "group:g2", depth: 2, isLastSibling: true }),
];

describe("rail reducer patch coverage branches", () => {
  const dragOf = (rows: readonly RailRow[], key: string) =>
    applyEvents(rows, [{ type: RAIL_EVENT.DRAG_START, rowKey: key }]);

  it("rejects an inside drop on a non-folder, non-layer target", () => {
    const rows = [row("src"), row("role", { kind: ROW_KIND.ROLE, canFold: true })];
    const dragging = dragOf(rows, "src");
    const state = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "role", zone: RAIL_DROP_ZONE.INSIDE, isAllowed: true },
    });
    expect(state.dropRejection).toBe(RAIL_DROP_REJECTION.CAPABILITY);
    expect(state.dropTarget).toBeNull();
  });

  it("short circuits a repeated command refusal and a repeated structural rejection", () => {
    const rows = [row("src"), row("dst")];
    const dragging = dragOf(rows, "src");
    const refused = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "dst", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: false },
    });
    // same target/zone/isAllowed -> early return keeps the very same object
    expect(
      reduceRailInteraction(rows, refused, {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "dst", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: false },
      }),
    ).toBe(refused);
    const self = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "src", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
    });
    expect(self.dropRejection).toBe(RAIL_DROP_REJECTION.SELF);
    expect(
      reduceRailInteraction(rows, self, {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "src", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
      }),
    ).toBe(self);
    // same valid target repeated -> early return
    const valid = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "dst", zone: RAIL_DROP_ZONE.AFTER, isAllowed: true },
    });
    expect(
      reduceRailInteraction(rows, valid, {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "dst", zone: RAIL_DROP_ZONE.AFTER, isAllowed: true },
      }),
    ).toBe(valid);
  });
});

describe("rail state reducer", () => {
  it("keeps root and member rest / hover / focus / panel-hover states equivalent to #1453", () => {
    const rows = [
      row("root"),
      row("member", { parentKey: "folder:f", depth: 2 }),
      row("folder:f", { kind: ROW_KIND.FOLDER, canFold: true }),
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
        target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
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

    const refused = reduceRailInteraction(nestedRows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:c", zone: RAIL_DROP_ZONE.INSIDE, isAllowed: false },
    });
    expect(deriveRailRowStates(nestedRows, refused).get("layer:c")).toMatchObject({
      interaction: RAIL_INTERACTION.DROP_INVALID,
      grip: RAIL_OCCUPANT.HIDDEN,
      tree: RAIL_OCCUPANT.SHOWN,
    });
  });

  it("ignores drag start for a row without drag capability", () => {
    const rows = [row("read-only", { isDraggable: false })];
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
        canFold: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        foldAncestorKeys: ["group:g1", "group:inner"],
        depth: 3,
        isLastSibling: true,
      }),
    ];
    const outerFolded = applyEvents(rows, [
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", isFolded: true },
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
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", isFolded: true },
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:inner", isFolded: true },
    ]);
    expect(deriveRailRowStates(rows, bothFolded).get("layer:deep")).toMatchObject({
      hiddenByAncestor: "group:inner",
    });
  });

  it("role fold hides root members through the independent fold ancestor chain", () => {
    const rows = [
      row("role:base", { kind: ROW_KIND.ROLE, canFold: true }),
      row("layer:root", {
        kind: ROW_KIND.LAYER,
        foldAncestorKeys: ["role:base"],
      }),
      row("folder:f", {
        kind: ROW_KIND.FOLDER,
        canFold: true,
        foldAncestorKeys: ["role:base"],
      }),
      row("member", {
        parentKey: "folder:f",
        depth: 2,
        foldAncestorKeys: ["role:base", "folder:f"],
      }),
    ];
    const folded = applyEvents(rows, [
      { type: RAIL_EVENT.SET_FOLD, rowKey: "role:base", isFolded: true },
    ]);
    const derived = deriveRailRowStates(rows, folded);
    expect(derived.get("role:base")).toMatchObject({
      fold: RAIL_FOLD.COLLAPSED,
      hiddenByAncestor: null,
    });
    for (const key of ["layer:root", "folder:f", "member"]) {
      expect(derived.get(key)).toMatchObject({
        interaction: RAIL_INTERACTION.HIDDEN,
        fold: RAIL_FOLD.HIDDEN,
        hiddenByAncestor: "role:base",
      });
    }
  });

  it("ignores fold events for non-canFold rows", () => {
    const rows = [row("leaf")];
    const initial = createRailInteractionState();
    expect(
      reduceRailInteraction(rows, initial, {
        type: RAIL_EVENT.SET_FOLD,
        rowKey: "leaf",
        isFolded: true,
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
        canFold: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        foldAncestorKeys: ["group:g1", "group:inner"],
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

  it("keeps open panel owners isRaised and de-duplicates repeated opens", () => {
    const state = applyEvents(nestedRows, [
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "group:g1" },
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "group:g1" },
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "layer:a" },
    ]);
    expect(state.openPanelOwners).toEqual(["group:g1", "layer:a"]);
    const derived = deriveRailRowStates(nestedRows, state);
    expect(derived.get("group:g1")?.isRaised).toBe(true);
    expect(derived.get("layer:a")?.isRaised).toBe(true);
    expect(derived.get("group:g2")?.isRaised).toBe(false);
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
        target: { rowKey: "missing", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
      }),
    ).toBe(initial);
    const next = reduceRailInteraction(rows, initial, {
      type: RAIL_EVENT.SET_FOLD,
      rowKey: "group:g1",
      isFolded: true,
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
          target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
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
        canFold: true,
      }),
      row("layer:deep", {
        parentKey: "group:inner",
        foldAncestorKeys: ["group:g1", "group:inner"],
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
          target: { rowKey: "layer:a", zone: RAIL_DROP_ZONE.AFTER, isAllowed: false },
        },
      ]),
    );
    expect(changedRailRowKeys(deepBefore, deepDrag).length).toBeLessThanOrEqual(5);
  });

  it("treats semantic hidden and ancestor hidden as non-painted rows", () => {
    const rows = [row("gone", { isHidden: true }), ...nestedRows];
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
      row("folder:f", { kind: ROW_KIND.FOLDER, canFold: true }),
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
      row("group:g", { kind: ROW_KIND.GROUP, canFold: true }),
      row("folder:f", { kind: ROW_KIND.FOLDER, canFold: true }),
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
        { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g", isFolded: true },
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
        { type: RAIL_EVENT.SET_FOLD, rowKey: "folder:f", isFolded: true },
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
    expect(RAIL_ATTRIBUTE.DROP).toBe("data-foliplus-rail-drop");
    expect(RAIL_ATTRIBUTE.PUSH).toBe("data-foliplus-rail-push");
    expect(RAIL_ATTRIBUTE.DRAG_FOLDED).toBe("data-foliplus-rail-drag-folded");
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
        target: { rowKey, zone, isAllowed: true },
      });
    const self = over("layer:a", RAIL_DROP_ZONE.BEFORE);
    expect(self.dropTarget).toBeNull();
    expect(self.dropRejection).toBe(RAIL_DROP_REJECTION.SELF);
    const ancestor = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "group:g1" },
    ]);
    const descendant = reduceRailInteraction(nestedRows, ancestor, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:a", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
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
      isAllowed: true,
    });
  });

  it("never paints a gap on an ancestor-hidden row", () => {
    const dragging = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
      { type: RAIL_EVENT.SET_FOLD, rowKey: "group:g1", isFolded: true },
    ]);
    const target = reduceRailInteraction(nestedRows, dragging, {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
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
      row("folder:f", { kind: ROW_KIND.FOLDER, canFold: true }),
      row("layer:a", { parentKey: "folder:f", depth: 2 }),
      row("layer:b", { parentKey: "folder:f", depth: 2 }),
    ];
    const rest = deriveRailRowStates(rows, createRailInteractionState());
    const dragging = deriveRailRowStates(
      rows,
      applyEvents(rows, [{ type: RAIL_EVENT.DRAG_START, rowKey: "folder:f" }]),
    );
    expect(rest.get("layer:a")?.isDragFolded).toBe(false);
    expect(dragging.get("layer:a")?.isDragFolded).toBe(true);
    expect(dragging.get("layer:b")?.isDragFolded).toBe(true);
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
    expect(ended.get("layer:a")?.isDragFolded).toBe(false);
  });

  it("clears a drop target without ending the drag session", () => {
    const rows = [row("layer:a"), row("layer:b")];
    const dragging = applyEvents(rows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
      {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
      },
    ]);
    const cleared = reduceRailInteraction(rows, dragging, {
      type: RAIL_EVENT.DRAG_CLEAR,
    });
    expect(cleared.draggedRowKey).toBe("layer:a");
    expect(cleared.dropTarget).toBeNull();
  });
});

describe("rail paint contract for the DOM adapter", () => {
  it("derives all five #1365 drop states into the row paint map", () => {
    const dragging = applyEvents(nestedRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
    ]);
    const dragPaint = deriveRailRowStates(nestedRows, dragging);
    expect(dragPaint.get("layer:a")?.drop).toBe(RAIL_DROP_STATE.SOURCE);
    expect(dragPaint.get("layer:b")?.drop).toBe(null);

    const withDrop = (zone: RailDropZone, isAllowed: boolean) =>
      deriveRailRowStates(
        nestedRows,
        reduceRailInteraction(nestedRows, dragging, {
          type: RAIL_EVENT.DRAG_OVER,
          target: { rowKey: "layer:b", zone, isAllowed },
        }),
      ).get("layer:b")?.drop;
    expect(withDrop(RAIL_DROP_ZONE.BEFORE, true)).toBe(RAIL_DROP_STATE.BEFORE);
    expect(withDrop(RAIL_DROP_ZONE.AFTER, true)).toBe(RAIL_DROP_STATE.AFTER);
    expect(withDrop(RAIL_DROP_ZONE.INSIDE, true)).toBe(RAIL_DROP_STATE.JOIN);
    expect(withDrop(RAIL_DROP_ZONE.INSIDE, false)).toBe(RAIL_DROP_STATE.REFUSE);

    // A group child's containment is physical: an inside zone on a group is
    // rejected by the reducer. Join/refuse also hold on a folder-branch target.
    const folderRows = [
      row("root"),
      row("folder:f", { kind: ROW_KIND.FOLDER, canFold: true }),
    ];
    const folderDrag = applyEvents(folderRows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "root" },
    ]);
    const withFolderDrop = (zone: RailDropZone, isAllowed: boolean) =>
      deriveRailRowStates(
        folderRows,
        reduceRailInteraction(folderRows, folderDrag, {
          type: RAIL_EVENT.DRAG_OVER,
          target: { rowKey: "folder:f", zone, isAllowed },
        }),
      ).get("folder:f")?.drop;
    expect(withFolderDrop(RAIL_DROP_ZONE.INSIDE, true)).toBe(RAIL_DROP_STATE.JOIN);
    expect(withFolderDrop(RAIL_DROP_ZONE.INSIDE, false)).toBe(RAIL_DROP_STATE.REFUSE);

    const ended = reduceRailInteraction(nestedRows, dragging, {
      type: RAIL_EVENT.DRAG_END,
    });
    expect(deriveRailRowStates(nestedRows, ended).get("layer:a")?.drop).toBe(null);
  });

  it("marks the panel focus owner without moving the row cursor", () => {
    const rows = [row("owner"), row("other")];
    const state = applyEvents(rows, [
      { type: RAIL_EVENT.FOCUS_ROW, rowKey: "owner" },
      { type: RAIL_EVENT.FOCUS_PANEL, ownerKey: "owner" },
    ]);
    const derived = deriveRailRowStates(rows, state);
    expect(derived.get("owner")).toMatchObject({
      interaction: RAIL_INTERACTION.FOCUS,
      isPanelFocusOwner: true,
    });
    expect(derived.get("other")?.isPanelFocusOwner).toBe(false);
    const blurred = reduceRailInteraction(rows, state, {
      type: RAIL_EVENT.BLUR_PANEL,
      ownerKey: "owner",
    });
    expect(deriveRailRowStates(rows, blurred).get("owner")?.isPanelFocusOwner).toBe(
      false,
    );
  });

  it("dirty-diffs the new paint fields and keyed additions", () => {
    const rest = deriveRailRowStates(nestedRows, createRailInteractionState());
    const dragging = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [{ type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" }]),
    );
    expect(changedRailRowKeys(rest, dragging)).toEqual(["layer:a"]);

    const withDrop = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [
        { type: RAIL_EVENT.DRAG_START, rowKey: "layer:a" },
        {
          type: RAIL_EVENT.DRAG_OVER,
          target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
        },
      ]),
    );
    expect(changedRailRowKeys(dragging, withDrop)).toEqual(["layer:b"]);
    const panelFocus = deriveRailRowStates(
      nestedRows,
      applyEvents(nestedRows, [{ type: RAIL_EVENT.FOCUS_PANEL, ownerKey: "layer:c" }]),
    );
    expect(changedRailRowKeys(rest, panelFocus)).toEqual(["layer:c"]);

    const added = new Map(withDrop);
    added.set("new:row", rest.get("layer:a")!);
    const typedRestCell: RailRowState = rest.get("layer:a")!;
    added.set("new:row", typedRestCell);
    expect(changedRailRowKeys(withDrop, added)).toEqual(["new:row"]);
    expect(changedRailRowKeys(added, withDrop)).toEqual(["new:row"]);
  });
});

describe("rail reducer stale and no-op paths", () => {
  const rows = nestedRows;

  it("returns the same state for stale identities and no-op transitions", () => {
    const initial = createRailInteractionState(["group:g2"]);
    const stale: readonly RailEvent[] = [
      { type: RAIL_EVENT.POINTER_OVER, rowKey: "layer:a", panelOwnerKey: "missing" },
      { type: RAIL_EVENT.POINTER_OUT, rowKey: "layer:a", panelOwnerKey: "missing" },
      { type: RAIL_EVENT.FOCUS_ROW, rowKey: "missing" },
      { type: RAIL_EVENT.BLUR_ROW, rowKey: "missing" },
      { type: RAIL_EVENT.FOCUS_PANEL, ownerKey: "missing" },
      { type: RAIL_EVENT.BLUR_PANEL, ownerKey: "missing" },
      {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "layer:b", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
      },
      { type: RAIL_EVENT.DRAG_END },
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "missing" },
      { type: RAIL_EVENT.PANEL_CLOSE, ownerKey: "missing" },
    ];
    for (const event of stale) {
      expect(reduceRailInteraction(rows, initial, event)).toBe(initial);
    }
    const folded = reduceRailInteraction(rows, initial, {
      type: RAIL_EVENT.SET_FOLD,
      rowKey: "group:g1",
      isFolded: true,
    });
    const unfolded = reduceRailInteraction(rows, folded, {
      type: RAIL_EVENT.SET_FOLD,
      rowKey: "group:g1",
      isFolded: false,
    });
    expect(unfolded.foldedKeys.has("group:g1")).toBe(false);
  });

  it("clears only the matching hover, focus and panel owner", () => {
    const panelHover = applyEvents(rows, [
      { type: RAIL_EVENT.POINTER_OVER, rowKey: "layer:a", panelOwnerKey: "layer:a" },
    ]);
    expect(
      reduceRailInteraction(rows, panelHover, {
        type: RAIL_EVENT.POINTER_OUT,
        rowKey: "layer:a",
        panelOwnerKey: "layer:b",
      }),
    ).toBe(panelHover);
    expect(
      reduceRailInteraction(rows, panelHover, {
        type: RAIL_EVENT.POINTER_OUT,
        rowKey: "layer:a",
        panelOwnerKey: "layer:a",
      }).hoveredPanelOwnerKey,
    ).toBe(null);

    const rowHover = applyEvents(rows, [
      { type: RAIL_EVENT.POINTER_OVER, rowKey: "layer:a" },
    ]);
    expect(
      reduceRailInteraction(rows, rowHover, {
        type: RAIL_EVENT.POINTER_OUT,
        rowKey: "layer:b",
      }),
    ).toBe(rowHover);
    expect(
      reduceRailInteraction(rows, rowHover, {
        type: RAIL_EVENT.POINTER_OUT,
        rowKey: "layer:a",
      }).hoveredRowKey,
    ).toBe(null);

    const focused = applyEvents(rows, [
      { type: RAIL_EVENT.FOCUS_ROW, rowKey: "layer:a" },
    ]);
    expect(
      reduceRailInteraction(rows, focused, {
        type: RAIL_EVENT.BLUR_ROW,
        rowKey: "layer:b",
      }),
    ).toBe(focused);
    expect(
      reduceRailInteraction(rows, focused, {
        type: RAIL_EVENT.BLUR_ROW,
        rowKey: "layer:a",
      }).focusedRowKey,
    ).toBe(null);

    const panelFocus = applyEvents(rows, [
      { type: RAIL_EVENT.FOCUS_PANEL, ownerKey: "layer:a" },
    ]);
    expect(
      reduceRailInteraction(rows, panelFocus, {
        type: RAIL_EVENT.BLUR_PANEL,
        ownerKey: "layer:b",
      }),
    ).toBe(panelFocus);
    expect(
      reduceRailInteraction(rows, panelFocus, {
        type: RAIL_EVENT.BLUR_PANEL,
        ownerKey: "layer:a",
      }).focusInsidePanelOwnerKey,
    ).toBe(null);

    const opened = applyEvents(rows, [
      { type: RAIL_EVENT.PANEL_OPEN, ownerKey: "layer:a" },
    ]);
    expect(
      reduceRailInteraction(rows, opened, {
        type: RAIL_EVENT.PANEL_CLOSE,
        ownerKey: "layer:b",
      }),
    ).toBe(opened);
    expect(
      reduceRailInteraction(rows, opened, {
        type: RAIL_EVENT.PANEL_CLOSE,
        ownerKey: "layer:a",
      }).openPanelOwners,
    ).toEqual([]);
    expect(reduceRailInteraction(rows, panelHover, { type: RAIL_EVENT.DRAG_END })).toBe(
      panelHover,
    );
  });
});

describe("rail reducer remaining branch coverage", () => {
  const dragOf = (rows: readonly RailRow[], key: string) =>
    applyEvents(rows, [{ type: RAIL_EVENT.DRAG_START, rowKey: key }]);

  it("rejects an inside drop on a group even when its capability accepts layers", () => {
    // The GROUP guard is a physical-membership rule, not a capability accident.
    // canContain would otherwise allow the join, so this pins the dedicated
    // rejection instead of the generic capability branch.
    const rows: readonly RailRow[] = [
      row("src"),
      row("grp", {
        kind: ROW_KIND.GROUP,
        canFold: true,
        canContain: [ROW_KIND.LAYER],
      }),
    ];
    const state = reduceRailInteraction(rows, dragOf(rows, "src"), {
      type: RAIL_EVENT.DRAG_OVER,
      target: { rowKey: "grp", zone: RAIL_DROP_ZONE.INSIDE, isAllowed: true },
    });
    expect(state.dropRejection).toBe(RAIL_DROP_REJECTION.CAPABILITY);
    expect(state.dropTarget).toBeNull();
  });

  it("treats a stale drag source key as no drag source", () => {
    const rows: readonly RailRow[] = [
      row("grp", { kind: ROW_KIND.FOLDER, canFold: true }),
      row("child", { parentKey: "grp", depth: 2 }),
    ];
    const state = {
      ...createRailInteractionState([]),
      draggedRowKey: "gone",
    };
    const derived = deriveRailRowStates(rows, state);
    expect(derived.get("child")?.isDragFolded).toBe(false);
    expect(derived.get("child")?.drop).toBeNull();
  });

  it("ignores a drop target whose row is no longer in the View", () => {
    const rows: readonly RailRow[] = [row("src"), row("dst")];
    const state = {
      ...createRailInteractionState([]),
      draggedRowKey: "src",
      dropTarget: { rowKey: "ghost", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
    };
    const derived = deriveRailRowStates(rows, state);
    expect(derived.get("dst")?.push).toBeNull();
    expect(derived.get("src")?.drop).toBe(RAIL_DROP_STATE.SOURCE);
  });

  it("ignores a hidden target with no visible sibling bucket", () => {
    const rows: readonly RailRow[] = [
      row("parent", { isHidden: true, canFold: true }),
      row("dst", { parentKey: "parent", depth: 2, isHidden: true }),
    ];
    const state = {
      ...createRailInteractionState([]),
      draggedRowKey: "src",
      dropTarget: { rowKey: "dst", zone: RAIL_DROP_ZONE.BEFORE, isAllowed: true },
    };
    const derived = deriveRailRowStates(rows, state);
    expect([...derived.values()].every(rowState => rowState.push === null)).toBe(true);
  });

  it("pushes the AFTER neighbour to its top edge", () => {
    const rows: readonly RailRow[] = [row("src"), row("dst"), row("next")];
    const state = applyEvents(rows, [
      { type: RAIL_EVENT.DRAG_START, rowKey: "src" },
      {
        type: RAIL_EVENT.DRAG_OVER,
        target: { rowKey: "dst", zone: RAIL_DROP_ZONE.AFTER, isAllowed: true },
      },
    ]);
    const derived = deriveRailRowStates(rows, state);
    expect(derived.get("next")?.push).toBe(RAIL_PUSH.TOP);
    expect(derived.get("src")?.push).toBeNull();
  });
});
describe("inside containment is derived from the kind descriptor", () => {
  it("R1: each row kind stays inside the document capability; folder is equal; group and role are empty", () => {
    for (const kind of Object.values(ROW_KIND)) {
      const derived = railCanContain(kind);
      if (kind === ROW_KIND.ROLE || kind === ROW_KIND.GROUP) {
        expect(derived, kind).toEqual([]);
        continue;
      }
      const capability: readonly string[] =
        ORDER_KIND_DESCRIPTOR[kind as keyof typeof ORDER_KIND_DESCRIPTOR].canContain;
      expect(
        derived.every(candidate => capability.includes(candidate)),
        kind,
      ).toBe(true);
    }
    expect(railCanContain(ROW_KIND.FOLDER)).toEqual([
      ...ORDER_KIND_DESCRIPTOR.folder.canContain,
    ]);
  });

  it("R2: reads the injected descriptor table instead of a copied literal", () => {
    const fake = {
      layer: { canContain: [] },
      folder: { canContain: [ROW_KIND.LAYER, ROW_KIND.GROUP] },
      group: { canContain: [ROW_KIND.LAYER] },
    };
    expect(railCanContain(ROW_KIND.FOLDER, fake)).toEqual([
      ROW_KIND.LAYER,
      ROW_KIND.GROUP,
    ]);
    expect(railCanContain(ROW_KIND.GROUP, fake)).toEqual([]);
    expect(railCanContain(ROW_KIND.ROLE, fake)).toEqual([]);
  });

  it("R3: no hand-written containment ternary or missing-row fallback survives", () => {
    const read = (rel: string): string =>
      readFileSync(resolve(process.cwd(), rel), "utf8");
    const adapter = read(
      "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts",
    );
    const state = read("foliplus/js/control/LayerControl/ui/listPanel/railState.ts");
    expect(adapter).not.toMatch(/entry\.kind === ORDER_KIND\.FOLDER\s*\?/);
    expect(state).not.toMatch(/target\.kind === ROW_KIND\.FOLDER\s*\?/);
    expect(adapter).toMatch(/railCanContain\(/);
  });

  it("R4: RailRow.canContain is a required row fact", () => {
    const missing: RailRow = {
      key: "k",
      kind: ROW_KIND.LAYER,
      parentKey: null,
      foldAncestorKeys: [],
      depth: 1,
      isLastSibling: true,
      isHidden: false,
      isDraggable: true,
      canFold: false,
      canContain: [],
    };
    // @ts-expect-error canContain is required: a row without it is a half-projected row
    const withoutContain: RailRow = {
      key: "k2",
      kind: ROW_KIND.LAYER,
      parentKey: null,
      foldAncestorKeys: [],
      depth: 1,
      isLastSibling: true,
      isHidden: false,
      isDraggable: true,
      canFold: false,
    };
    expect(missing.canContain).toEqual([]);
    expect(withoutContain.key).toBe("k2");
  });
});
