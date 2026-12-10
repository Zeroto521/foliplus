// test/js/control/LayerControl/ui/style/drag.fold — folder rows and folder drag.
import { attachedPanel, initFixture } from "../fixture.js";
import {
  dragEvent,
  folderFixture,
  folderRowOf,
  groupLayerFixture,
  rowOf,
} from "./drag.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { readRoleFold } from "#control/LayerControl/fold/index.js";
import {
  getNavigableItems,
  setActiveItem,
} from "#control/LayerControl/ui/listPanel/cursor.js";
import {
  isFolderFolded,
  resetFolderFold,
  resetRoleFold,
  toggleFold,
  toggleFolderFold,
} from "#control/LayerControl/ui/listPanel/drag.js";
import {
  handleDragOver,
  handleDragStart,
  handleDrop,
} from "#control/LayerControl/ui/listPanel/index.js";
import { handleKeyDown } from "#control/LayerControl/ui/listPanel/keyboard.js";
import { refreshFoldRows } from "#control/LayerControl/ui/listPanel/list.js";

describe("ui/list folder rows (fold)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const layoutFromRoles = (
    sections: Record<string, string[]>,
  ): Record<string, unknown> => {
    const keys = new Set<string>();
    for (const list of Object.values(sections)) for (const k of list) keys.add(k);
    return {
      version: 2,
      folders: [...keys].map(k => ({ key: k, name: k })),
      order: sections,
      members: {},
    };
  };

  const polygonLayer = () => ({
    options: {},
    getBounds: () => ({ isValid: () => true }),
  });

  it("toggleFolderFold hides members and persists foldedFolders", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(false);
    toggleFolderFold(ui, "overlay", "roads");
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
    const memberRow = ui.uiContainer!.querySelector(`[data-layer-id="rd1"]`);
    expect(memberRow!.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);
    // The in-memory fold set is the single source (persistence schedules it).
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(true);
  });

  it("keeps the folded folder row visible and hides only its members (issue 10)", () => {
    // The header is the only way back to the members, so folding must never
    // hide it. Two classes carry two different meanings: FOLDED is the row's
    // own state (chevron direction, accent rail), GROUP_FOLDED is "hidden
    // because my group is folded" and belongs to the members alone. Putting
    // GROUP_FOLDED on the header hid the whole folder from the panel.
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    toggleFolderFold(ui, "overlay", "roads");
    const folderRow = ui.uiContainer!.querySelector(`.${CONST.CLASSES.FOLDER_ROW}`)!;
    expect(folderRow.classList.contains(CONST.CLASSES.FOLDED)).toBe(true);
    expect(folderRow.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(false);
    const memberRow = ui.uiContainer!.querySelector('[data-layer-id="rd1"]')!;
    expect(memberRow.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);
  });

  it("persists foldedFolders when the save debounce flushes", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    // initFixture ends with real timers; take fake timers AFTER the fixture
    // so the save debounce can be flushed deterministically.
    vi.useFakeTimers();
    try {
      toggleFolderFold(ui, "overlay", "roads");
      // Flush the persistence debounce so the foldedFolders writer runs
      // (state.ts:38) and the record hits storage.
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      const rec = ui.c.controlState.load();
      expect(rec.foldedFolders["folder:overlay:roads"]).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keyboard Enter on a folder chevron folds the folder, not the role", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const foldBtn = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} .${CONST.CLASSES.FOLD_BTN}`,
    ) as HTMLButtonElement;
    foldBtn.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    handleKeyDown(ui, event);
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
    expect(ui.listPanel.foldedRoles.overlay).toBeUndefined();
  });

  it("whole-row click on a folder row folds the folder", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const folderRow = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    folderRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
  });

  it("toggleFolderFold folds then unfolds a folder", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    toggleFolderFold(ui, "overlay", "roads");
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
    toggleFolderFold(ui, "overlay", "roads");
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(false);
  });

  it("repaints the mounted rows in place instead of rebuilding them", () => {
    // A fold changes only which rows an ancestor hides, never the row set, the
    // order or a count. Rebuilding the whole list for it throws away every row
    // node (and the focus, panel anchors and drag session hanging off them), so
    // the same elements must survive the gesture and only their fold classes
    // may change.
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads", "rivers"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "rv1",
          name: "Rivers",
          role: "overlay",
          folder: "rivers",
          layer: polygonLayer(),
        },
      ],
    });
    const container = ui.uiContainer!;
    const before = {
      header: container.querySelector(
        `.${CONST.CLASSES.TOGGLE_ALL}[data-role="overlay"]`,
      ),
      roads: container.querySelector(
        `.${CONST.CLASSES.FOLDER_ROW}[data-folder-key="roads"]`,
      ),
      rivers: container.querySelector(
        `.${CONST.CLASSES.FOLDER_ROW}[data-folder-key="rivers"]`,
      ),
      rd1: container.querySelector('[data-layer-id="rd1"]'),
      rv1: container.querySelector('[data-layer-id="rv1"]'),
    };
    for (const [key, node] of Object.entries(before)) {
      expect(node, `fixture must mount ${key}`).not.toBeNull();
    }

    toggleFolderFold(ui, "overlay", "roads");

    // Same nodes: the fold is a repaint of the committed frame, not a render.
    expect(container.querySelector('[data-layer-id="rd1"]')).toBe(before.rd1);
    expect(container.querySelector('[data-layer-id="rv1"]')).toBe(before.rv1);
    expect(
      container.querySelector(`.${CONST.CLASSES.FOLDER_ROW}[data-folder-key="rivers"]`),
    ).toBe(before.rivers);
    expect(
      container.querySelector(`.${CONST.CLASSES.TOGGLE_ALL}[data-role="overlay"]`),
    ).toBe(before.header);
    // And the repaint still carries the fold fact to exactly the folded block.
    expect(before.rd1!.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);
    expect(before.rv1!.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(false);
  });

  it("repaints the fold title on the node the render path writes it to", () => {
    // Render contract: a folder row's action title lives on its fold button
    // (the row itself never carries one), a role header's lives on the row.
    // An in-place repaint must update the same node it rendered, not move the
    // title to the other one.
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const container = ui.uiContainer!;
    const folderRow = container.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    const folderBtn = folderRow.querySelector(
      `.${CONST.CLASSES.FOLD_BTN}`,
    ) as HTMLElement;
    const roleRow = container.querySelector(
      `.${CONST.CLASSES.TOGGLE_ALL}[data-role="overlay"]`,
    ) as HTMLElement;
    const roleBtn = roleRow.querySelector(`.${CONST.CLASSES.FOLD_BTN}`) as HTMLElement;
    expect(folderRow.hasAttribute("title")).toBe(false);
    expect(roleBtn.hasAttribute("title")).toBe(false);
    expect(folderBtn.getAttribute("title")).toBe(ui.T("fold_tooltip"));
    expect(roleRow.getAttribute("title")).toBe(ui.T("fold_tooltip"));

    toggleFolderFold(ui, "overlay", "roads");

    expect(folderBtn.getAttribute("title")).toBe(ui.T("unfold_tooltip"));
    expect(folderRow.hasAttribute("title")).toBe(false);
    expect(folderRow.getAttribute("aria-expanded")).toBe("false");
    expect(folderBtn.getAttribute("aria-expanded")).toBe("false");

    toggleFold(ui, "overlay");

    expect(roleRow.getAttribute("title")).toBe(ui.T("unfold_tooltip"));
    expect(roleBtn.hasAttribute("title")).toBe(false);
    expect(roleBtn.getAttribute("aria-expanded")).toBe("false");

    // Both directions restore the rendered wording.
    toggleFolderFold(ui, "overlay", "roads");
    toggleFold(ui, "overlay");
    expect(folderBtn.getAttribute("title")).toBe(ui.T("fold_tooltip"));
    expect(roleRow.getAttribute("title")).toBe(ui.T("fold_tooltip"));
  });

  it("touches nothing else when the panel is gone", () => {
    // The panel-less branch: with no container there is nothing to paint, so
    // the repaint must return before reading any other subsystem. A proxy that
    // throws on every other read is the assertion - a guard removal would go
    // on to close panels / sync the rail and trip it.
    const panelLess = new Proxy(
      { uiContainer: null },
      {
        get(target, prop) {
          if (prop === "uiContainer") return null;
          throw new Error(`read ${String(prop)} without a panel`);
        },
      },
    ) as unknown as Parameters<typeof refreshFoldRows>[0];

    refreshFoldRows(panelLess);
  });

  it("unfolding a role keeps a folded folder's members hidden", () => {
    // Two fold levels compose: a member is hidden when its role OR its folder
    // is folded. An in-place repaint must recompute that composition, not just
    // clear every member's class when the role unfolds.
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const member = () => ui.uiContainer!.querySelector('[data-layer-id="rd1"]')!;
    toggleFolderFold(ui, "overlay", "roads");
    toggleFold(ui, "overlay");
    expect(member().classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);

    toggleFold(ui, "overlay");

    expect(member().classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);
  });

  it("re-homes the cursor to the role header when its row is folded away", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const member = ui.uiContainer!.querySelector('[data-layer-id="rd1"]')!;
    setActiveItem(ui, getNavigableItems(ui).indexOf(member as HTMLElement));

    toggleFolderFold(ui, "overlay", "roads");

    const active = getNavigableItems(ui)[ui.listPanel.activeIdx ?? -1] as HTMLElement;
    expect(active.classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
    expect(active.getAttribute(CONST.DATA.ROLE)).toBe("overlay");

    // Unfolding leaves the cursor where it is: the header was never hidden, so
    // the repaint reconciles by identity instead of re-homing again.
    toggleFolderFold(ui, "overlay", "roads");
    expect(getNavigableItems(ui)[ui.listPanel.activeIdx ?? -1]).toBe(active);
  });

  it("applies the author-declared default fold to the folder row (TDD, issue 10)", () => {
    window.CONFIG.folders = {
      overlay: [{ name: "roads", folded: true }],
      base: [],
    };
    try {
      const { ui } = initFixture({
        seedLayout: layoutFromRoles({ overlay: ["roads"] }),
        data: [
          {
            id: "rd1",
            name: "Roads",
            role: "overlay",
            folder: "roads",
            layer: polygonLayer(),
          },
        ],
      });
      const folderRow = ui.uiContainer!.querySelector(`.${CONST.CLASSES.FOLDER_ROW}`);
      expect(folderRow).not.toBeNull();
      expect(folderRow!.getAttribute("aria-expanded")).toBe("false");
      // The header carries its own fold state, never the members' hidden flag.
      expect(folderRow!.classList.contains(CONST.CLASSES.FOLDED)).toBe(true);
      expect(folderRow!.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(false);
      // The member row is folded too.
      const member = ui.uiContainer!.querySelector('[data-layer-id="rd1"]');
      expect(member!.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(true);
    } finally {
      delete window.CONFIG.folders;
    }
  });
});

describe("folder drag — beside-placement and refusal arms (round 4)", () => {
  /** A drag event with no dataTransfer: the pointer affordance is optional. */
  const noTransfer = (target: HTMLElement, clientY = 0): DragEvent =>
    ({
      target,
      clientY,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: null,
    }) as unknown as DragEvent;

  /** Pin a row's box so the drop zone is deterministic (jsdom rects are 0). */
  const pinRect = (row: HTMLElement, top: number, height: number): void => {
    row.getBoundingClientRect = () =>
      ({
        top,
        height,
        bottom: top + height,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
  };

  it("a folder drag over a same-role layer row with no transfer paints the beside marker", () => {
    // A member row belongs to the folder branch above it: hovering folder b's
    // member resolves to folder b's branch, which is a legal beside-placement
    // target for a folder drag. The pointer affordance is optional, so the
    // marker must paint without it.
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const row = rowOf(ui, "b1");
    pinRect(row, 100, 36);

    handleDragOver(ui, noTransfer(row, 104));

    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });

  it("a folder drag over its own member row is a no-op", () => {
    // A member row belongs to the folder branch above it. Hovering the dragged
    // folder's own members resolves to the dragged branch, which is a no-op:
    // the folder cannot be placed beside itself.
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const member = rowOf(ui, "a1");
    pinRect(member, 100, 36);
    const over = dragEvent(member, { dropEffect: "" }, 130);

    handleDragOver(ui, over);

    expect(over.preventDefault).not.toHaveBeenCalled();
    expect(member.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
    expect(member.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("a folder drag over a cross-role layer row names same_role_only", () => {
    // A layer row of the other role is not a branch target: the folder can only
    // reorder branches inside its own section, so the refusal is named.
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["a"], base: ["b"] },
        members: {},
      },
      data: [
        {
          id: "a1",
          name: "a1",
          role: "overlay",
          folder: "a",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "b1",
          name: "b1",
          role: "base",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const member = rowOf(ui, "b1");
    pinRect(member, 100, 36);
    const over = dragEvent(member, { dropEffect: "" }, 130);

    handleDragOver(ui, over);

    expect(showHint).toHaveBeenCalledWith(ui.config.name, "", ui.T("same_role_only"), {
      duration: expect.anything(),
    });
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("a folder dragged into a folder's middle zone without a transfer still draws the refusal", () => {
    // The "into" refusal does not depend on the pointer affordance: the dashed
    // blocked chrome and the no_nest sentence must appear without it.
    const { ui } = folderFixture(["a", "b"]);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const b = folderRowOf(ui, "b");
    pinRect(b, 100, 36);

    handleDragOver(ui, noTransfer(b, 118));

    expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BLOCKED)).toBe(true);
    expect(ui.listPanel.lastDragOverItem).toBe(b);
    expect(showHint).toHaveBeenCalled();
  });

  it("a group on another group's middle zone without a transfer refuses by name", () => {
    // Two layer groups never nest; the refusal is named whether or not the
    // browser supplied a dataTransfer.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    manager.registerLayer({
      id: "G2",
      name: "G2",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const row = rowOf(ui, "G2");
    pinRect(row, 100, 36);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    handleDragOver(ui, noTransfer(row, 118));

    expect(showHint).toHaveBeenCalled();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("a folder dropped on a row of the other role commits nothing", () => {
    // The else-if entry-order resolution refuses a cross-role target: the drop
    // must not move the folder into the other section.
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["a"], base: ["b"] },
        members: {},
      },
      data: [
        {
          id: "a1",
          name: "a1",
          role: "overlay",
          folder: "a",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "b1",
          name: "b1",
          role: "base",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const before = [...(ui.c.folderView.order.overlay ?? [])];

    handleDrop(ui, dragEvent(rowOf(ui, "b1"), {}, 130));

    expect(ui.c.folderView.order.overlay).toEqual(before);
    expect(ui.listPanel.dragFolder).toBeNull();
  });

  it("a folder dropped on a member of its own folder commits nothing", () => {
    // A member row belongs to the folder branch above it; dropping a folder on
    // a member of ITS OWN branch resolves to the dragged branch, which is a
    // no-op rather than a reorder against itself.
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const before = [...(ui.c.folderView.order.overlay ?? [])];

    handleDrop(ui, dragEvent(rowOf(ui, "a1"), {}, 130));

    expect(ui.c.folderView.order.overlay).toEqual(before);
    expect(ui.listPanel.dragFolder).toBeNull();
  });

  it("folderDropTarget returns null when no folder drag is armed", () => {
    // The defensive guard at drag.ts:148: a dragover with no armed folder
    // drag (dragFolder null) must no-op rather than dereference it.
    const { ui } = initFixture({
      data: [
        {
          id: "fold1",
          name: "F1",
          role: "overlay",
          folder: "roads",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const row = attachedPanel(ui).querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    const before = row.className;
    handleDragOver(ui, dragEvent(row));
    expect(row.className).toBe(before);
  });

  it("resetFolderFold drops the user opinion and falls back to the author default", () => {
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [{ key: "roads", name: "roads" }],
        order: { overlay: ["roads"] },
        members: {},
      },
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    // Author default = folded; the user expands, then Reset restores it.
    ui.listPanel.authorFoldedFolders = new Set(["folder:overlay:roads"]);
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
    toggleFolderFold(ui, "overlay", "roads");
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(false);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(false);

    expect(resetFolderFold(ui, "overlay", "roads")).toBe(true);

    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBeUndefined();
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
  });

  it("resetRoleFold drops the user opinion and falls back to the author default", () => {
    const { ui } = initFixture({});
    ui.listPanel.authorDefaultFoldedRoles = { overlay: true, base: false };
    toggleFold(ui, "overlay"); // explicit expand over an author fold
    expect(ui.listPanel.foldedRoles.overlay).toBe(false);
    expect(readRoleFold(ui.listPanel, "overlay")).toBe(false);

    expect(resetRoleFold(ui, "overlay")).toBe(true);

    expect(ui.listPanel.foldedRoles.overlay).toBeUndefined();
    // The effective state, not just the map key, is back on the author default.
    expect(readRoleFold(ui.listPanel, "overlay")).toBe(true);
    // Identity: the other role keeps its own (absent) opinion.
    expect(ui.listPanel.foldedRoles.base).toBeUndefined();
    expect(readRoleFold(ui.listPanel, "base")).toBe(false);
  });

  it("resetRoleFold restores an explicit expand in the other direction", () => {
    const { ui } = initFixture({});
    ui.listPanel.authorDefaultFoldedRoles = { overlay: false };
    toggleFold(ui, "overlay"); // user folds over an expanded author default
    expect(readRoleFold(ui.listPanel, "overlay")).toBe(true);

    expect(resetRoleFold(ui, "overlay")).toBe(true);

    expect(readRoleFold(ui.listPanel, "overlay")).toBe(false);
  });

  it("reset is a no-op when the user holds no opinion", () => {
    const { ui } = initFixture({});
    expect(resetFolderFold(ui, "overlay", "roads")).toBe(false);
    expect(resetRoleFold(ui, "overlay")).toBe(false);
  });
});
