// test/js/control/LayerControl/ui/listPanel/drag.refusal.test.ts
// A drop obeys the verdict dragover already made: a refused hover never commits,
// and a refused reorder never leaves a folder move behind.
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
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import {
  handleDragOver,
  handleDragStart,
  handleDrop,
} from "#control/LayerControl/ui/listPanel/index.js";

/** The transfer a hover paints into; the drop must agree with it. */
const transfer = () => ({ dropEffect: "" });

/** A base folder row and an overlay folder row sharing the display name "b".
 *  Reusing a folder name across roles is supported, and it is what makes the
 *  cross-role drop harmful: the drop resolves "b" in the dragged layer's role,
 *  so it can land in the overlay folder after the hover refused the base one. */
const crossRoleFixture = () =>
  initFixture({
    seedLayout: {
      version: 2,
      folders: [
        { key: "a", name: "a" },
        { key: "b", name: "b" },
      ],
      order: { overlay: ["a", "b"], base: ["b"] },
      members: {},
    },
    data: [
      {
        id: "a1",
        name: "a1",
        role: "overlay" as const,
        folder: "a",
        layer: { options: {}, eachLayer: vi.fn() },
      },
      {
        id: "b1",
        name: "b1",
        role: "base" as const,
        folder: "b",
        layer: { options: {}, eachLayer: vi.fn() },
      },
      {
        id: "R1",
        name: "R1",
        role: "overlay" as const,
        layer: { options: {}, eachLayer: vi.fn() },
      },
    ],
  });

/** The folder row of one role: the bare key is not unique across roles. */
const folderRowIn = (ui: LayerUI, role: string, key: string): HTMLElement =>
  Array.from(
    attachedPanel(ui).querySelectorAll<HTMLElement>(
      `[${CONST.DATA.FOLDER_KEY}="${key}"]`,
    ),
  ).find(el => el.getAttribute(CONST.DATA.ROLE) === role)!;

describe("a refused hover never commits", () => {
  const zones = [
    ["before", 102],
    ["into", 118],
    ["after", 134],
  ] as const;

  for (const [zone, clientY] of zones) {
    it(`writes nothing when a layer is dropped on the other role's folder row (${zone})`, () => {
      const { manager, ui } = crossRoleFixture();
      const baseFolder = folderRowIn(ui, "base", "b");
      pinRect(baseFolder, 100, 36);
      const moveToFolder = vi.spyOn(ui.c, "moveLayerToFolder");
      const moveToRoot = vi.spyOn(ui.c, "moveLayerToRootAt");
      const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
      handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

      const dataTransfer = transfer();
      const over = dragEvent(baseFolder, dataTransfer, clientY);
      handleDragOver(ui, over);

      // The hover refuses and paints it...
      expect(over.preventDefault).toHaveBeenCalled();
      expect(dataTransfer.dropEffect).toBe("none");
      expect(showHint).toHaveBeenCalled();

      handleDrop(ui, dragEvent(baseFolder, {}, clientY));

      // ...so the drop commits nothing: no folder move, no root reposition.
      expect(moveToFolder).not.toHaveBeenCalled();
      expect(moveToRoot).not.toHaveBeenCalled();
      expect(manager.folderNameOf("R1")).toBeNull();
      expect(ui.listPanel.dragEntry).toBeNull();
    });
  }

  it("commits nothing when a group is dropped on a folder member row", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    ui.c.findLayer = vi.fn(() => ({
      eachLayer: vi.fn(),
      _layers: {},
    })) as never;
    const member = rowOf(ui, "b1");
    pinRect(member, 100, 36);
    const reorder = vi.spyOn(ui.c, "reorderLayer");
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    const dataTransfer = transfer();
    const over = dragEvent(member, dataTransfer, 118);
    handleDragOver(ui, over);

    expect(over.preventDefault).toHaveBeenCalled();
    expect(dataTransfer.dropEffect).toBe("none");

    handleDrop(ui, dragEvent(member, {}, 118));

    expect(reorder).not.toHaveBeenCalled();
    expect(manager.folderNameOf("G1")).toBeNull();
    expect(showHint).toHaveBeenCalled();
  });

  it("commits nothing when a group is dropped on another group's middle", () => {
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
    const target = rowOf(ui, "G2");
    pinRect(target, 100, 36);
    const reorder = vi.spyOn(ui.c, "reorderLayer");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    const dataTransfer = transfer();
    handleDragOver(ui, dragEvent(target, dataTransfer, 118));
    expect(dataTransfer.dropEffect).toBe("none");

    handleDrop(ui, dragEvent(target, {}, 118));

    expect(reorder).not.toHaveBeenCalled();
  });

  it("still reorders a group dropped on another group's edge", () => {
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
    const target = rowOf(ui, "G2");
    pinRect(target, 100, 36);
    const before = manager.layers.map(layer => layer.id);
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    const dataTransfer = transfer();
    handleDragOver(ui, dragEvent(target, dataTransfer, 102));
    expect(dataTransfer.dropEffect).toBe("move");

    handleDrop(ui, dragEvent(target, {}, 102));

    expect(manager.layers.map(layer => layer.id)).not.toEqual(before);
  });

  it("keeps the layer in its folder when the reorder is refused", () => {
    // The folder move ran before the reorder veto: a cross-role target first
    // pulled the layer out of its folder, then showed the refusal.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "B0", name: "B0", role: "base" });
    const baseRow = rowOf(ui, "B0");
    pinRect(baseRow, 100, 36);
    const moveToFolder = vi.spyOn(ui.c, "moveLayerToFolder");
    const reorder = vi.spyOn(ui.c, "reorderLayer");
    handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "" }));
    expect(manager.folderNameOf("a1")).toBe("a");

    const dataTransfer = transfer();
    const over = dragEvent(baseRow, dataTransfer, 118);
    handleDragOver(ui, over);

    expect(over.preventDefault).toHaveBeenCalled();
    expect(dataTransfer.dropEffect).toBe("none");

    handleDrop(ui, dragEvent(baseRow, {}, 118));

    expect(moveToFolder).not.toHaveBeenCalled();
    expect(reorder).not.toHaveBeenCalled();
    expect(manager.folderNameOf("a1")).toBe("a");
    expect(ui.listPanel.dragEntry).toBeNull();
  });
});

describe("the guard keeps the legal drops", () => {
  it("still takes a layer into a same-role folder", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    pinRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    const dataTransfer = transfer();
    handleDragOver(ui, dragEvent(row, dataTransfer, 118));
    expect(dataTransfer.dropEffect).toBe("move");

    handleDrop(ui, dragEvent(row, {}, 118));

    expect(manager.folderNameOf("R1")).toBe("b");
  });

  it("still adopts a member row's folder and commits the reorder", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const member = rowOf(ui, "b1");
    pinRect(member, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    const dataTransfer = transfer();
    handleDragOver(ui, dragEvent(member, dataTransfer, 118));
    expect(dataTransfer.dropEffect).toBe("move");

    handleDrop(ui, dragEvent(member, {}, 118));

    expect(manager.folderNameOf("R1")).toBe("b");
    expect(ui.listPanel.dragEntry).toBeNull();
  });
});
