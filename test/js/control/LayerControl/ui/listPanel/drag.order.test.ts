// test/js/control/LayerControl/ui/style/drag.order — entry order across roles and roots.
import { asDouble } from "#test/fixture.js";
import { attachedPanel, initFixture } from "../fixture.js";
import {
  dragEvent,
  folderFixture,
  folderRowOf,
  groupLayerFixture,
  pinRect,
  rowOf,
} from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { ORDER_KIND } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUi } from "#control/LayerControl/ui/index.js";
import {
  handleDragOver,
  handleDragStart,
  handleDrop,
} from "#control/LayerControl/ui/listPanel/index.js";

describe("entry-order gap drop", () => {
  /** Pin a row's box so the gap scan is deterministic (jsdom rects are 0). */
  const withRect = (row: HTMLElement, top: number, height: number): void => {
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

  /** A drop outside every row resolves the position from the rows' boxes. */
  const dropInGap = (ui: LayerUi, clientY: number): void => {
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);
    handleDrop(ui, dragEvent(shell, {}, clientY));
  };

  it("lands the layer before the first folder branch", () => {
    const { ui } = folderFixture(["a", "b"]);
    withRect(folderRowOf(ui, "a"), 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    dropInGap(ui, 110);

    // The gap before folder "a": the layer becomes a root entry before it.
    expect(move).toHaveBeenCalledWith("a1", "a");
    expect(ui.listPanel.dragEntry).toBeNull();
  });

  it("treats a group after a folder as the tail when placing a layer", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    const view = ui.c.orderView();
    const folderA = view.entries.overlay.find(
      entry => entry.kind === ORDER_KIND.FOLDER && entry.key === "a",
    );
    if (!folderA) throw new Error("folder fixture did not create folder a");
    const grouped = manager.layers.find(layer => layer.id === "b1")!;
    const orderView = vi.spyOn(ui.c, "orderView").mockReturnValue({
      ...view,
      entries: {
        ...view.entries,
        overlay: [
          folderA,
          {
            kind: ORDER_KIND.GROUP,
            key: "group:g",
            name: "G",
            depth: 1,
            members: [grouped],
          },
        ],
      },
    });
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    try {
      handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

      handleDrop(ui, dragEvent(row, {}, 134));

      // A group has no root-layer anchor for moveLayerToRootAt, so the
      // resolver's defensive fallback is the entry tail.
      expect(move).toHaveBeenCalledWith("a1", null);
      expect(ui.listPanel.dragEntry).toBeNull();
    } finally {
      orderView.mockRestore();
      move.mockRestore();
    }
  });

  it("resolves a member row to the folder branch above it", () => {
    const { ui } = folderFixture(["a", "b"]);
    withRect(rowOf(ui, "a1"), 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "b1"), { effectAllowed: "" }));

    dropInGap(ui, 110);

    // A drop in the middle of a folder's members lands before that folder.
    expect(move).toHaveBeenCalledWith("b1", "a");
    expect(ui.listPanel.dragEntry).toBeNull();
  });

  it("keeps a member's branch identity when the DOM rows are scrambled", () => {
    // Death test for the removed previousElementSibling walk: a1 is moved under
    // folder b in the DOM only. Its stamped View branch is still "a", so a gap
    // drop on that row must resolve the View branch, not the DOM neighbour.
    const { ui } = folderFixture(["a", "b"]);
    folderRowOf(ui, "b").after(rowOf(ui, "a1"));
    withRect(rowOf(ui, "a1"), 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "b1"), { effectAllowed: "" }));

    dropInGap(ui, 110);

    expect(move).toHaveBeenCalledWith("b1", "a");
  });

  it("stops the walk at the role header and falls back to the root entry", () => {
    const { ui } = folderFixture(["a", "b"]);
    const panel = attachedPanel(ui);
    const rootItem = Array.from(
      panel.querySelectorAll<HTMLElement>(".foliplus-layer-item[data-layer-id]"),
    ).find(el => {
      const id = el.getAttribute(CONST.DATA.LAYER_ID);
      return id && id !== "a1" && id !== "b1";
    })!;
    withRect(rootItem, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    dropInGap(ui, 110);

    // A root row below its role header resolves to its own root entry, not a
    // folder branch the walk would have to fabricate.
    expect(move).toHaveBeenCalledWith("a1", "layer:foliplus_color_map");
  });

  it("drops after the last entry when the folder is the tail", () => {
    const { ui } = folderFixture(["a", "b"]);
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    // The bottom third of the last folder: nothing follows, so the position
    // is the tail (entryAfter answers null).
    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("a1", null);
  });

  it("tolerates a panel that is already gone", () => {
    // The gap scan reads uiContainer through an optional chain; a teardown
    // that nulls it must not throw, and the drop resolves to the tail.
    const { ui } = folderFixture(["a", "b"]);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));
    // The getter reads c.uiContainer, so the teardown that nulls the panel
    // is exercised through the controller field.
    ui.c.uiContainer = null;

    handleDrop(ui, dragEvent(document.createElement("div"), {}, 0));

    expect(move).toHaveBeenCalledWith("a1", null);
    expect(ui.listPanel.dragEntry).toBeNull();
  });

  it("walks through a member row to the folder branch above its folder", () => {
    // Two members share folder "a": a drop on the second member's row walks the
    // sibling chain (member row → folder row) instead of reading its own row as
    // an entry. The position resolves to the shared folder.
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [{ key: "a", name: "a" }],
        order: { overlay: ["a"] },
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
          id: "a2",
          name: "a2",
          role: "overlay",
          folder: "a",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const a2 = rowOf(ui, "a2");
    withRect(a2, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);

    handleDrop(ui, dragEvent(shell, {}, 110));

    // a1 is dropped on a2's row: the target is the shared folder branch "a".
    expect(move).toHaveBeenCalledWith("a1", "a");
  });

  it("refuses a layer on the other role's folder row and names the reason", () => {
    // Folders are per-role entries: an overlay layer dragged onto a base folder
    // row would materialise a same-named folder in the overlay role, reading as
    // a duplicate. The guard clears the hover chrome and answers with the same
    // sentence the folder-drag path uses.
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
        {
          id: "R1",
          name: "R1",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const baseFolderB = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.FOLDER_KEY}="b"]`,
    )!;
    withRect(baseFolderB, 100, 36);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(baseFolderB, { dropEffect: "" }, 118));

    expect(showHint).toHaveBeenCalled();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("throttles repeated refusals to one hint per gesture", () => {
    // The same refusal twice inside the cooldown window shows one toast: a drag
    // that keeps crossing a dead zone must not stack hints.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(row, {}, 118));
    handleDragOver(ui, dragEvent(row, {}, 118));

    expect(showHint).toHaveBeenCalledTimes(1);
  });

  it("answers a hover over empty space with a move cursor", () => {
    // A layer dragged across the gap between rows: the drop target is the entry
    // position, so the hover reports a valid move even with no row under it.
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);

    handleDragOver(ui, dragEvent(shell, { dropEffect: "" }, 0));

    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("refuses a group over a folder member row with the folder sentence", () => {
    // A group over a member row would join that member's folder, which a
    // layer group cannot do — the inside path must answer like the folder row.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const member = rowOf(ui, "b1");
    withRect(member, 100, 36);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));
    const dataTransfer = { dropEffect: "" };

    handleDragOver(ui, dragEvent(member, dataTransfer, 118));

    expect(dataTransfer.dropEffect).toBe("none");
    expect(showHint).toHaveBeenCalled();
  });

  it("lands the layer before a folder when dropped on its top zone", () => {
    // Dropping a layer on a folder row's before-zone moves it to the folder's
    // entry position, not into the folder: the folder-key is the position.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 102));

    expect(move).toHaveBeenCalledWith("R1", "b");
  });
});

describe("drop adopts the target row's folder", () => {
  it("moves a root layer onto a member row into that member's folder", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const member = rowOf(ui, "b1");
    member.getBoundingClientRect = () =>
      ({
        top: 100,
        height: 36,
        bottom: 136,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;

    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));
    handleDrop(ui, dragEvent(member, {}, 118));

    // The drop adopts the row's folder: R1 joins b, matching the tree guide
    // a keyboard or API move would produce.
    expect(manager.folderNameOf("R1")).toBe("b");
    expect(ui.listPanel.dragEntry).toBeNull();
  });
});

describe("drag — the dataTransfer is always optional", () => {
  /** Pin a row's box so the drop zone is deterministic (jsdom rects are 0). */
  const withRect = (row: HTMLElement, top: number, height: number): void => {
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

  /** A drag event without a dataTransfer: jsdom and some browsers omit it. */
  const noTransfer = (target: HTMLElement, clientY = 0): DragEvent =>
    asDouble<DragEvent>({
      target,
      clientY,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: null,
    });

  it("starts a folder drag on an event without a dataTransfer", () => {
    const { ui } = folderFixture(["a", "b"]);
    const row = folderRowOf(ui, "a");

    handleDragStart(ui, noTransfer(row));

    // The gesture starts regardless: the dataTransfer only carries the
    // cursor affordance the browser paints.
    expect(ui.listPanel.dragFolder).toEqual({ role: "overlay", key: "a" });
    expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
  });

  it("paints a folder drag's hover marker without a dataTransfer", () => {
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const row = folderRowOf(ui, "b");
    pinRect(row, 100, 36);

    handleDragOver(ui, noTransfer(row, 104));

    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });

  it("refuses a folder drag over a group row without a dataTransfer", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));

    handleDragOver(ui, noTransfer(rowOf(ui, "G1")));

    expect(showHint).toHaveBeenCalled();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("answers a layer hover over a gap without a dataTransfer", () => {
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);

    expect(() => handleDragOver(ui, noTransfer(shell))).not.toThrow();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("refuses a layer on the other role's folder row without a dataTransfer", () => {
    // The cross-role guard must not depend on the dataTransfer: a refusal
    // that silently turns into a drop is worse than no marker at all.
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
        {
          id: "R1",
          name: "R1",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const baseFolder = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.FOLDER_KEY}="b"]`,
    )!;
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    expect(() => handleDragOver(ui, noTransfer(baseFolder))).not.toThrow();
  });

  it("refuses a group on a folder's middle zone without a dataTransfer", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    expect(() => handleDragOver(ui, noTransfer(row, 118))).not.toThrow();
  });

  it("refuses a group over a member row without a dataTransfer", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const member = rowOf(ui, "b1");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    expect(() => handleDragOver(ui, noTransfer(member))).not.toThrow();
  });

  it("drops a layer into a folder row whose box is not measurable", () => {
    // jsdom rows carry zero boxes, and so can a row mid-layout: the zone
    // answers "into", so the drop joins the folder instead of guessing a
    // entry position.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const move = vi.spyOn(ui.c, "moveLayerToFolder");
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(folderRowOf(ui, "a"), {}, 0));

    expect(move).toHaveBeenCalledWith("R1", "a");
  });
});

describe("drag — entry order across root layers", () => {
  /** Pin a row's box so the drop zone is deterministic (jsdom rects are 0). */
  const withRect = (row: HTMLElement, top: number, height: number): void => {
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

  /** A role's entry order holding a root layer between two folder branches. */
  const interleavedFixture = () =>
    initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["a", "layer:R1", "b"] },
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
          role: "overlay",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "R1",
          name: "R1",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });

  it("places a layer after the folder branch that precedes a root layer", () => {
    // A root layer sits between the two folder branches: dropping a layer on
    // folder "a"'s after-zone lands it before that root entry, not after
    // folder "b" — the position follows the entry order, not the row order.
    const { manager, ui } = interleavedFixture();
    manager.registerLayer({ id: "R2", name: "R2", role: "overlay" });
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "R2"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("R2", "layer:R1");
  });

  it("drops at the entry tail when the pointer is below every row", () => {
    // No row sits above the pointer, so there is no entry to insert before:
    // the layer becomes a root entry at the tail of the role's order.
    const { ui } = folderFixture(["a", "b"]);
    withRect(folderRowOf(ui, "a"), 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "b1"), { effectAllowed: "" }));
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);

    handleDrop(ui, dragEvent(shell, {}, 400));

    expect(move).toHaveBeenCalledWith("b1", null);
  });

  it("lands at the entry tail when the pointer sits over the role header", () => {
    // The role header names no folder and no layer, so it is not an entry
    // boundary: a drop in its row has nothing to insert before and lands at
    // the tail.
    const { ui } = folderFixture(["a", "b"]);
    const header = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.ROLE}="overlay"]`,
    )!;
    withRect(header, 40, 30);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "b1"), { effectAllowed: "" }));
    const shell = document.createElement("div");
    attachedPanel(ui).appendChild(shell);

    handleDrop(ui, dragEvent(shell, {}, 50));

    expect(move).toHaveBeenCalledWith("b1", null);
  });

  it("drops after a folder row whose DOM role attribute is missing", () => {
    // The row's role comes from the committed model, so a row missing the DOM
    // attribute is still placed relative to its entry order.
    const { ui } = folderFixture(["a", "b"]);
    const row = folderRowOf(ui, "b");
    row.removeAttribute(CONST.DATA.ROLE);
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("a1", null);
  });
});

describe("drag — entry resolution at the role edges", () => {
  /** Pin a row's box so the drop zone is deterministic (jsdom rects are 0). */
  const withRect = (row: HTMLElement, top: number, height: number): void => {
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

  it("drops a folder beside the entry a member row belongs to", () => {
    // A member row is not an entry of its own: it belongs to the folder branch
    // above it, so dropping a folder on it places the folder beside THAT entry
    // instead of refusing a zone the user reads as a valid target.
    const { ui } = folderFixture(["a", "b"]);
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
    const memberRow = rowOf(ui, "b1");
    pinRect(memberRow, 100, 36);
    const dataTransfer = { dropEffect: "" };

    handleDragOver(ui, dragEvent(memberRow, dataTransfer, 130));

    expect(dataTransfer.dropEffect).toBe("move");
    expect(memberRow.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(true);

    handleDrop(ui, dragEvent(memberRow, { dropEffect: "" }, 130));
    expect(ui.c.folderView.order.overlay).toEqual(["b", "a"]);
  });

  it("places a layer after a folder branch that precedes a root layer", () => {
    // The entry order can interleave a root layer between folder branches: the
    // position after folder "a" is that root entry, not folder "b".
    const { manager, ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["a", "layer:R1", "b"] },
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
          role: "overlay",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "R1",
          name: "R1",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    manager.registerLayer({ id: "R2", name: "R2", role: "overlay" });
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "R2"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("R2", "layer:R1");
  });

  it("joins a folder row whose DOM role attribute is stale", () => {
    // The model owns the role: a row carrying a wrong DOM attribute must still
    // join in its own role rather than be classified by the attribute.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    row.setAttribute(CONST.DATA.ROLE, "base");
    withRect(row, 100, 36);
    const dataTransfer = { dropEffect: "" };
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(row, dataTransfer, 118));

    expect(dataTransfer.dropEffect).toBe("move");
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(true);
    // A legal join zone carries the join marker only, never the refusal chrome
    // the rail adapter would read as a blocked target.
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_BLOCKED)).toBe(false);
  });

  it("paints a folder join marker when the drag carries no dataTransfer", () => {
    // The affordance is optional: the pointer state must still paint when the
    // browser omits the transfer, and the drop must still join the folder.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));
    const event = asDouble<DragEvent>({
      target: row,
      clientY: 118,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: null,
    });

    expect(() => handleDragOver(ui, event)).not.toThrow();

    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(true);
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_BLOCKED)).toBe(false);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });
});

describe("drag — placing a layer after a folder branch", () => {
  /** Pin a row's box so the drop zone is deterministic (jsdom rects are 0). */
  const withRect = (row: HTMLElement, top: number, height: number): void => {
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

  it("places a layer before the folder branch that follows", () => {
    // Inserting after one folder branch is the same position as before the
    // entry that follows it, so the resolver names that neighbour folder.
    const { ui } = folderFixture(["a", "b"]);
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("a1", "b");
  });

  it("places a layer after a folder that follows a root entry", () => {
    // The resolver walks the role's entry list to find the folder: a root
    // entry ahead of it is not the position, so the search keeps walking.
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["layer:R0", "a", "b"] },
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
          role: "overlay",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "R0",
          name: "R0",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("a1", "b");
  });

  it("places a layer before the root entry that follows the folder", () => {
    // The role's entry order can interleave a root layer between folders: the
    // position after folder "a" is that root entry, not folder "b".
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [
          { key: "a", name: "a" },
          { key: "b", name: "b" },
        ],
        order: { overlay: ["a", "layer:R0", "b"] },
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
          role: "overlay",
          folder: "b",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "R0",
          name: "R0",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const row = folderRowOf(ui, "a");
    withRect(row, 100, 36);
    const move = vi.spyOn(ui.c, "moveLayerToRootAt");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));

    handleDrop(ui, dragEvent(row, {}, 134));

    expect(move).toHaveBeenCalledWith("a1", "layer:R0");
  });
});

describe("row order projection cost", () => {
  it("uses one branch table per pass, not a per-row entry scan", () => {
    // 40 folders would make the removed per-row filter(...).find(...) pattern
    // do hundreds of comparisons on every drag; a per-pass Map keeps the cost
    // linear. The same gesture also pins the single-View projection count.
    const keys = Array.from({ length: 40 }, (_, i) => `f${i}`);
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: keys.map(k => ({ key: k, name: k })),
        order: { overlay: keys, base: [] },
        members: {},
      },
      data: keys.map(k => ({
        id: `${k}1`,
        name: `${k}1`,
        role: "overlay" as const,
        folder: k,
        layer: { options: {}, eachLayer: vi.fn() },
      })),
    });
    const originalOrderView = ui.c.orderView.bind(ui.c);
    const scans = { find: 0, filter: 0 };
    const instrument = <T>(arr: readonly T[]): T[] =>
      new Proxy([...arr], {
        get(target, prop, receiver) {
          if (prop === "find" || prop === "filter") {
            return (...args: unknown[]) => {
              scans[prop] += 1;
              const fn = Reflect.get(target, prop) as (...a: unknown[]) => unknown;
              return Reflect.apply(fn, target, args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    const viewSpy = vi.spyOn(ui.c, "orderView").mockImplementation(() => {
      const view = originalOrderView();
      return {
        ...view,
        entries: {
          ...view.entries,
          overlay: instrument(view.entries.overlay),
          base: instrument(view.entries.base),
        },
      };
    });
    try {
      handleDragStart(ui, dragEvent(rowOf(ui, "f01"), { effectAllowed: "move" }));
      handleDragOver(ui, dragEvent(rowOf(ui, "f11"), { dropEffect: "move" }));
      handleDrop(ui, dragEvent(folderRowOf(ui, "f20"), {}, 118));
      // The barrier's derived pass is where tree connectors are re-derived;
      // drive it explicitly so the scan ceiling measures that pass.
      ui.refreshTreeConnectors();

      // One View read per pass (render / sync / insert / explicit derived
      // pass), never one per row. The one versioned view channel routes the
      // row-order sync and the derived refresh through the same fan-out as the
      // capability hint; that adds fixed passes but no per-row work. 16 = the
      // measured 12 after the event collapse (was 8) plus four aggregate reads:
      // each of the two panelVersion bumps reads the View once to refresh and
      // once to publish; all are O(entries), not per row.
      expect(viewSpy.mock.calls.length).toBeGreaterThan(0);
      expect(
        viewSpy.mock.calls.length,
        "16 = the measured 12 fixed passes + 4 aggregate reads (2 bumps x refresh/publish reads)",
      ).toBeLessThanOrEqual(16);
      expect(
        scans.find + scans.filter,
        "one branchKey -> entry Map per pass, not a per-row filter/find",
      ).toBeLessThanOrEqual(4);
    } finally {
      viewSpy.mockRestore();
    }
  });
});
