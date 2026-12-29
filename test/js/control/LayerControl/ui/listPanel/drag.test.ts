// test/js/control/LayerControl/ui/style/drag — the drag engine, blocked hint and hover chrome.
import { asDouble } from "#test/fixture.js";
import { attachedPanel, initFixture } from "../fixture.js";
import {
  dragEvent,
  folderFixture,
  folderRowOf,
  makeUi,
  orderOf,
  overlays,
  pinRect,
  rowOf,
} from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { type LayerRecord, ROLE } from "#core/layer/index.js";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { clearDragState } from "#control/LayerControl/ui/listPanel/drag.js";
import {
  handleDragEnd,
  handleDragLeave,
  handleDragOver,
  handleDragStart,
  handleDrop,
  showReorderBlockedHint,
  toggleFold,
} from "#control/LayerControl/ui/listPanel/index.js";
import { flushRailState } from "#control/LayerControl/ui/listPanel/railAdapter.js";
import {
  RAIL_ATTRIBUTE,
  RAIL_DROP_STATE,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";

describe("ui/drag", () => {
  describe("folder branch drag (issue 9)", () => {
    it("starts a folder drag with the branch identity and auto-folds it", () => {
      // A folder row owns no registry entry, so the gesture carries the branch
      // identity (role + key) the layout knows. The auto-fold makes the branch
      // read as one unit while it travels.
      const { ui } = folderFixture(["a", "b"]);
      const row = folderRowOf(ui, "a");
      handleDragStart(ui, dragEvent(row, { effectAllowed: "" }));
      expect(ui.listPanel.dragFolder).toEqual({ role: "overlay", key: "a" });
      // The row is the drag source: it must stay in the DOM and carry the
      // dragging chrome. A rebuild here cancels the native drag.
      expect(row.isConnected).toBe(true);
      expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
      // The gesture is not a fold decision: nothing persisted.
      const saved = window.localStorage.getItem(CONST.STORAGE.KEY) ?? "";
      expect(saved).not.toContain("folder:overlay:a");
    });

    it("drops a folder branch after another folder", () => {
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const target = folderRowOf(ui, "b");
      // jsdom rects are all zero, so any positive clientY is the bottom half.
      handleDrop(ui, dragEvent(target, {}, 10));
      expect(ui.c.folderView.order.overlay).toEqual(["b", "a"]);
      expect(ui.listPanel.dragFolder).toBeNull();
    });

    it("leaves the fold state alone across a folder drag", () => {
      const { ui } = folderFixture(["a", "b"]);
      ui.listPanel.foldedFolders["folder:overlay:a"] = true;
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      handleDragEnd(ui);
      expect(ui.listPanel.foldedFolders["folder:overlay:a"]).toBe(true);
    });

    it("refuses a drop onto a layer row or the other role", () => {
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const before = [...(ui.c.folderView.order.overlay ?? [])];
      // A layer row is not a branch target.
      const layerRow = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="b1"]`,
      ) as HTMLElement;
      handleDrop(ui, dragEvent(layerRow));
      expect(ui.c.folderView.order.overlay).toEqual(before);
    });

    it("drops a folder before a root layer row (P1 #1289 regression)", () => {
      // Clean localStorage: a folder declared by the author (member a1 sits
      // between the two root layers by registration order) and two unassigned
      // root layers. The user drags the folder branch onto the root2 row.
      const { manager, ui } = initFixture({
        seedLayout: {
          version: 2,
          folders: [{ key: "a", name: "a" }],
          order: {},
          members: {},
        },
        data: [
          { id: "root1", name: "root1", role: "overlay" as const },
          {
            id: "a1",
            name: "a1",
            role: "overlay" as const,
            folder: "a",
            layer: { options: {}, eachLayer: vi.fn() },
          },
          { id: "root2", name: "root2", role: "overlay" as const },
        ],
      });
      const row = rowOf(ui, "root2");
      pinRect(row, 100, 36);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      // Pointer on the top edge of root2's row: the folder lands BEFORE it.
      handleDrop(ui, dragEvent(row, {}, 102));
      expect(manager.folderView.order.overlay).toEqual([
        "layer:root1",
        "a",
        "layer:root2",
      ]);
    });
  });

  describe("folder branch drag — hover chrome", () => {
    it("marks the folder row under the pointer and clears the previous one", () => {
      const { ui } = folderFixture(["a", "b", "c"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const b = folderRowOf(ui, "b");
      const c = folderRowOf(ui, "c");
      pinRect(b, 100, 36);
      pinRect(c, 140, 36);
      const overB = dragEvent(b, { dropEffect: "" }, 130);
      handleDragOver(ui, overB);
      expect(overB.preventDefault).toHaveBeenCalled();
      expect(overB.dataTransfer!.dropEffect).toBe("move");
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(true);
      expect(ui.listPanel.lastDragOverItem).toBe(b);
      // Moving to another branch takes the chrome off the previous one.
      handleDragOver(ui, dragEvent(c, { dropEffect: "" }, 170));
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(c.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(true);
      expect(ui.listPanel.lastDragOverItem).toBe(c);
    });

    it("marks the top half as a before-target", () => {
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const b = folderRowOf(ui, "b");
      pinRect(b, 100, 36);
      handleDragOver(ui, dragEvent(b, { dropEffect: "" }, 104));
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
    });

    it("refuses a folder dropped into another folder", () => {
      const { ui } = folderFixture(["a", "b"]);
      const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const b = folderRowOf(ui, "b");
      pinRect(b, 100, 36);
      // The middle third is the "into" gesture: a folder never nests.
      const over = dragEvent(b, { dropEffect: "" }, 118);
      handleDragOver(ui, over);
      expect(over.dataTransfer!.dropEffect).toBe("none");
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      // The refused zone draws a dashed outline: without it the middle half of
      // the row is a strip that neither lights up nor accepts.
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BLOCKED)).toBe(true);
      expect(ui.listPanel.lastDragOverItem).toBe(b);
      expect(showHint).toHaveBeenCalledWith(
        ui.config.name,
        "",
        ui.translate("no_nest"),
        {
          duration: expect.anything(),
        },
      );
    });

    it("clears the chrome when the pointer leaves the folder rows", () => {
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const b = folderRowOf(ui, "b");
      handleDragOver(ui, dragEvent(b, { dropEffect: "" }, 10));
      // A role header is not a branch target: the chrome must clear.
      const roleRow = attachedPanel(ui).querySelector(
        `${CONST.SEL.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
      ) as HTMLElement;
      const away = dragEvent(roleRow, { dropEffect: "" }, 10);
      handleDragOver(ui, away);
      expect(away.preventDefault).not.toHaveBeenCalled();
      expect(away.dataTransfer!.dropEffect).toBe("none");
      expect(b.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("refuses the dragged folder's own row and a row of the other role", () => {
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      const own = dragEvent(folderRowOf(ui, "a"), { dropEffect: "" }, 10);
      handleDragOver(ui, own);
      expect(own.dataTransfer!.dropEffect).toBe("none");
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      // A folder row of the other role is not a branch target either. The
      // role comes from the committed model, so republish the frame; the DOM
      // attribute is not an input.
      const b = folderRowOf(ui, "b");
      const frame = ui.listPanel.rowFrame!;
      ui.listPanel.rowFrame = {
        ...frame,
        rowAt: element => {
          const row = frame.rowAt(element);
          return row?.key === "folder:overlay:b" ? { ...row, role: ROLE.BASE } : row;
        },
      };
      const otherRole = dragEvent(b, { dropEffect: "" }, 10);
      handleDragOver(ui, otherRole);
      expect(otherRole.dataTransfer!.dropEffect).toBe("none");
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("ignores a row the committed frame does not know", () => {
      const { ui } = folderFixture(["a", "b"]);
      const row = folderRowOf(ui, "a");
      const frame = ui.listPanel.rowFrame!;
      ui.listPanel.rowFrame = { ...frame, rowAt: () => null };
      handleDragStart(ui, dragEvent(row, { effectAllowed: "" }));
      expect(ui.listPanel.dragFolder).toBeNull();
    });

    it("ignores a known frame row that owns no layer", () => {
      const { ui } = folderFixture(["a", "b"]);
      const row = folderRowOf(ui, "a");
      const frame = ui.listPanel.rowFrame!;
      const header = frame.rows.find(r => r.key.startsWith("role:"))!;
      ui.listPanel.rowFrame = { ...frame, rowAt: () => header };
      handleDragStart(ui, dragEvent(row, { effectAllowed: "" }));
      expect(ui.listPanel.dragFolder).toBeNull();
      expect(ui.listPanel.dragEntry).toBeNull();
    });
  });

  describe("clearing a gesture", () => {
    it("starts the next gesture from a clean list", () => {
      // The clearDragState comment promises a clean slate. Without this direct
      // pin, a leftover active entry or hover item would make the next gesture
      // resolve against the previous one - the assertions below are that claim.
      const { ui } = folderFixture(["a", "b"]);
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      handleDragOver(ui, dragEvent(folderRowOf(ui, "b"), { dropEffect: "" }, 10));
      expect(ui.listPanel.dragFolder).not.toBeNull();
      expect(ui.listPanel.lastDragOverItem).not.toBeNull();
      clearDragState(ui);
      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.dragFolder).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });
  });

  describe("drag start — the gesture keys the entry, not the position", () => {
    it("handleDragStart keys the session with the registry entry behind the row", () => {
      const ui = makeUi({ containers: ["a", "b"] });
      const row = attachedPanel(ui).querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="a"]`,
      )!;
      const dataTransfer = { effectAllowed: "" };

      handleDragStart(ui, dragEvent(row, dataTransfer));

      expect(ui.listPanel.dragEntry?.id).toBe("a");
      expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
      expect(dataTransfer.effectAllowed).toBe("move");
    });

    it("handleDragStart is a no-op when the press began on a floating panel", () => {
      const ui = makeUi({ containers: ["a", "b"] });
      const row = attachedPanel(ui).querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="a"]`,
      )!;
      document.body.appendChild(ui.uiContainer!);
      const registry = ensureOverlayRegistry(ui.c.map);
      const unregister = registry.register({
        id: "test.press",
        isOpen: () => true,
        panels: () => [row],
        close: () => {},
        dismissOn: "mousedown",
        pressPriority: 100,
      });
      row.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      const event = dragEvent(row);

      handleDragStart(ui, event);

      // The drag never starts; preventDefault stops the browser's drag.
      expect(ui.listPanel.dragEntry).toBeNull();
      expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
      expect(event.preventDefault).toHaveBeenCalled();
      unregister();
    });

    it("handleDragStart ignores rows the registry does not know", () => {
      const ui = makeUi({ containers: ["a", "b"] });
      const orphan = document.createElement("div");
      orphan.className = CONST.CLASSES.LAYER_ITEM;
      attachedPanel(ui).appendChild(orphan);

      handleDragStart(ui, dragEvent(orphan));

      // No registry entry, no drag: the row names nothing that can move.
      expect(ui.listPanel.dragEntry).toBeNull();
      expect(orphan.classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
    });

    it("handleDragStart is a no-op when the press starts outside any row", () => {
      const ui = makeUi({ containers: ["a"] });
      const shell = document.createElement("div");
      attachedPanel(ui).appendChild(shell);

      handleDragStart(ui, dragEvent(shell));

      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("handleDragStart tolerates a null dataTransfer", () => {
      const ui = makeUi({ containers: ["a"] });
      const row = attachedPanel(ui).querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="a"]`,
      )!;
      const event = {
        target: row,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        dataTransfer: null,
      } as unknown as DragEvent;

      handleDragStart(ui, event);

      // The drag is active; the class is added; no crash on dataTransfer.
      expect(ui.listPanel.dragEntry?.id).toBe("a");
      expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
    });

    it("handleDragEnd disarms the session and strips every marker", () => {
      const ui = makeUi({ containers: ["a", "b"] });
      handleDragStart(ui, dragEvent(rowOf(ui, "a")));
      const rows = Array.from(
        attachedPanel(ui).querySelectorAll<HTMLElement>(CONST.SEL.LAYER_ITEM),
      );
      rows[0].classList.add(CONST.CLASSES.DRAG_OVER_TOP);
      rows[1].classList.add(CONST.CLASSES.DRAG_OVER_BOTTOM);
      ui.listPanel.lastDragOverItem = rows[0];

      handleDragEnd(ui);

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      rows.forEach(row => {
        expect(row.classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
        expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
        expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      });
    });

    it("an active drag tears down when the control unbinds", () => {
      // The unbind boundary removes the dragend listener: without the
      // teardown running here, no later native event can finish it, and the
      // session would outlive the panel it pointed at.
      const { ui } = initFixture({ data: overlays(2) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L0")));

      ui.unbindEvents();

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      expect(rowOf(ui, "L0").classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
    });

    it("an active drag tears down even when the panel is already gone", () => {
      // The pure session state (the entry reference, the hover marker) must
      // clear on unbind even with no container left to strip classes from.
      const { manager, ui } = initFixture({ data: overlays(2) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L0")));
      manager.uiContainer = null;

      ui.unbindEvents();

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("handleDragLeave clears the marker on the row being left", () => {
      const ui = makeUi({ containers: ["a"] });
      const row = rowOf(ui, "a");
      row.classList.add(CONST.CLASSES.DRAG_OVER_TOP);

      handleDragLeave(dragEvent(row));

      expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
    });

    it("handleDragLeave also clears the rail drop target when given the UI", () => {
      const { ui } = folderFixture(["a", "b"]);
      const row = folderRowOf(ui, "b");
      handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));
      pinRect(row, 100, 36);
      handleDragOver(ui, dragEvent(row, { dropEffect: "" }, 104));
      expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
      flushRailState(ui);
      expect(row.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.BEFORE);
      // The ui-bearing overload clears both the legacy class and the
      // reducer-owned drop target; the class-only overload cannot.
      handleDragLeave(dragEvent(row), ui);
      expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      flushRailState(ui);
      expect(row.hasAttribute(RAIL_ATTRIBUTE.DROP)).toBe(false);
    });
  });

  describe("mid-gesture validation — the session is identity-checked at use", () => {
    it("a drop after an intervening reorder moves the layer the user grabbed", () => {
      // The positional bug this pins: dragstart saved index 1 for L1; a
      // bringLayerToFront during the gesture shifted the registry so index 1
      // named L0 — the old code moved L0. Identity matching moves L1.
      const { manager, ui } = initFixture({ data: overlays(4) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      expect(orderOf(manager)).toEqual(["L0", "L1", "L2", "L3"]);

      manager.bringLayerToFront("L3");
      expect(orderOf(manager)).toEqual(["L3", "L0", "L1", "L2"]);

      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      // L1 landed at L0's slot; the grabbed layer moved, not the neighbor.
      expect(orderOf(manager)).toEqual(["L3", "L1", "L0", "L2"]);
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("a drop after the dragged layer was unregistered is a no-op", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      manager.unregisterLayer("L1");

      const changes: string[] = [];
      ui.events.on(EVENTS.LAYER_SHOWN_CHANGED, payload => changes.push(payload.id));
      const before = orderOf(manager);

      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      expect(orderOf(manager)).toEqual(before);
      expect(changes).toEqual([]);
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("a drop after the dragged id was replaced underneath is a no-op", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      // Out with the active entry, in with a same-id replacement: the session
      // holds the OLD object, and the registry's indexOf must miss it.
      manager.unregisterLayer("L1");
      manager.registerLayer({ id: "L1", name: "L1 again" });

      const before = orderOf(manager);
      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      expect(orderOf(manager)).toEqual(before);
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("a drop whose target row left the registry commits nothing and ends the session", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const targetRow = rowOf(ui, "L0");
      manager.unregisterLayer("L0");

      const before = orderOf(manager);
      handleDrop(ui, dragEvent(targetRow));

      expect(orderOf(manager)).toEqual(before);
      // The target names a layer the registry no longer holds, so there is
      // nothing to move onto: the gesture is over.
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("handleDragOver is a no-op until a drag starts", () => {
      const { ui } = initFixture({ data: overlays(3) });
      const rowL0 = rowOf(ui, "L0");

      handleDragOver(ui, dragEvent(rowL0));

      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("handleDragOver paints no marker over a target with no layer identity", () => {
      const { ui } = initFixture({ data: overlays(3) });
      const row = rowOf(ui, "L0");
      handleDragStart(ui, dragEvent(rowOf(ui, "L2")));
      const frame = ui.listPanel.rowFrame!;
      const header = frame.rows.find(r => r.key.startsWith("role:"))!;
      ui.listPanel.rowFrame = { ...frame, rowAt: () => header };

      handleDragOver(ui, dragEvent(row));

      expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("handleDragOver is a no-op when the hover lands outside any row", () => {
      const { ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const shell = document.createElement("div");
      attachedPanel(ui).appendChild(shell);

      handleDragOver(ui, dragEvent(shell));

      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("handleDrop retires the gesture on a target with no layer identity", () => {
      const { ui, manager } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L2")));
      const frame = ui.listPanel.rowFrame!;
      const header = frame.rows.find(r => r.key.startsWith("role:"))!;
      ui.listPanel.rowFrame = { ...frame, rowAt: () => header };
      const before = orderOf(manager);

      handleDrop(ui, dragEvent(rowOf(ui, "L0"), {}, 10));

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(orderOf(manager)).toEqual(before);
    });

    it("handleDragOver paints the top marker and moves it between rows", () => {
      const { ui } = initFixture({ data: overlays(3) });
      // L2 dragged from the bottom: both L0 and L1 sit above it.
      handleDragStart(ui, dragEvent(rowOf(ui, "L2")));
      const rowL0 = rowOf(ui, "L0");
      const rowL1 = rowOf(ui, "L1");

      handleDragOver(ui, dragEvent(rowL0));
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);

      // The marker follows the pointer: the previous row is cleaned, the
      // hovered one takes it.
      handleDragOver(ui, dragEvent(rowL1));
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(rowL1.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
    });

    it("handleDragOver marks a blocked move none on a real dataTransfer", () => {
      const { ui } = initFixture({
        data: [...overlays(1), { id: "B0", name: "B0", role: "base" as const }],
      });
      handleDragStart(ui, dragEvent(rowOf(ui, "L0")));
      const dataTransfer = { dropEffect: "" };

      handleDragOver(ui, dragEvent(rowOf(ui, "B0"), dataTransfer));

      expect(dataTransfer.dropEffect).toBe("none");
      expect(rowOf(ui, "B0").classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(
        false,
      );
    });

    it("handleDragOver tolerates a blocked move on a drag event without dataTransfer", () => {
      const { ui } = initFixture({
        data: [...overlays(1), { id: "B0", name: "B0", role: "base" as const }],
      });
      handleDragStart(ui, dragEvent(rowOf(ui, "L0")));
      const event = {
        target: rowOf(ui, "B0"),
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as DragEvent;

      expect(() => handleDragOver(ui, event)).not.toThrow();
      expect(rowOf(ui, "B0").classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(
        false,
      );
    });

    it("handleDragOver paints no marker over the dragged row itself", () => {
      const { ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));

      handleDragOver(ui, dragEvent(rowOf(ui, "L1")));

      expect(rowOf(ui, "L1").classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(
        false,
      );
      expect(rowOf(ui, "L1").classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(
        false,
      );
    });

    it("handleDragOver tolerates an allowed move without a dataTransfer", () => {
      const { ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L2")));
      const event = {
        target: rowOf(ui, "L0"),
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as DragEvent;

      expect(() => handleDragOver(ui, event)).not.toThrow();
      expect(rowOf(ui, "L0").classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(
        true,
      );
    });

    it("handleDrop is a no-op when no drag is active", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      const before = orderOf(manager);

      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      expect(orderOf(manager)).toEqual(before);
    });

    it("handleDragLeave ignores targets that are not layer rows", () => {
      initFixture({ data: overlays(2) });
      const shell = document.createElement("div");

      expect(() => handleDragLeave(dragEvent(shell))).not.toThrow();
      expect(shell.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
    });

    it("a drop on the dragged row ends the gesture without a commit", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      const reorder = vi.spyOn(ui.c, "reorderLayer");
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const before = orderOf(manager);

      handleDrop(ui, dragEvent(rowOf(ui, "L1")));

      // Same slot: nothing moves, and the session is over — a programmatic
      // drop sends no native dragend, so the teardown must happen here.
      expect(reorder).not.toHaveBeenCalled();
      expect(ui.listPanel.dragEntry).toBeNull();
      expect(orderOf(manager)).toEqual(before);
    });

    it("a drop outside every row lands the layer at the entry tail", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const shell = document.createElement("div");
      attachedPanel(ui).appendChild(shell);
      const before = orderOf(manager);

      handleDrop(ui, dragEvent(shell));

      // No row under the pointer: the layer becomes a root entry at the tail
      // of the role's entry order (jsdom rects are all zero, so no row is
      // "before" the pointer), which the registry order follows.
      expect(before).toEqual(["L0", "L1", "L2"]);
      expect(orderOf(manager)).toEqual(["L0", "L2", "L1"]);
      expect(manager.folderView.order.overlay ?? []).toContain("layer:L1");
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("a blocked cross-group drop hints, commits nothing and closes the session", () => {
      const { manager, ui } = initFixture({
        data: [
          ...overlays(2),
          { id: "B0", name: "B0", role: "base" as const },
          { id: "B1", name: "B1", role: "base" as const },
        ],
      });
      handleDragStart(ui, dragEvent(rowOf(ui, "B0")));
      const before = orderOf(manager);
      // The runtime hint system binds map.foliplus.hint.set during attach,
      // so the spy wraps the bound function the drop actually calls.
      const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");

      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      expect(showHint).toHaveBeenCalled();
      expect(orderOf(manager)).toEqual(before);
      // A drop ends the gesture: a programmatic drop never receives the native
      // dragend, so the refusal has to close the session itself.
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("handleDragOver re-resolves the dragged position on every event", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L2")));
      // L2 starts at the bottom; after the gesture-start reorder below, L2
      // is on top — a marker painted from a saved index would point the
      // wrong way.
      manager.bringLayerToFront("L2");
      expect(orderOf(manager)).toEqual(["L2", "L0", "L1"]);

      const rowL0 = rowOf(ui, "L0");
      handleDragOver(ui, dragEvent(rowL0));

      // L0 sits below the dragged L2: the bottom marker, not the top one.
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(true);
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
    });

    it("handleDragOver does nothing once the session is stale", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      manager.unregisterLayer("L1");
      const rowL0 = rowOf(ui, "L0");

      handleDragOver(ui, dragEvent(rowL0));

      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(ui.listPanel.lastDragOverItem).toBeNull();
    });

    it("handleDragOver and handleDrop ignore a row the frame does not know", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const orphan = document.createElement("div");
      orphan.className = CONST.CLASSES.LAYER_ITEM;
      attachedPanel(ui).appendChild(orphan);

      handleDragOver(ui, dragEvent(orphan));
      handleDrop(ui, dragEvent(orphan));

      // The row names no model row, so neither handler acts on it.
      expect(orphan.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
      expect(orphan.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
      expect(orphan.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(false);
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      expect(orderOf(manager)).toEqual(["L0", "L1", "L2"]);
      expect(ui.listPanel.dragEntry).toBeNull();
    });
  });

  describe("layer drop on a folder row", () => {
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

    it("places the layer before the entry when the pointer is on the top edge", () => {
      const { manager, ui } = folderFixture(["a", "b"]);
      manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
      const row = folderRowOf(ui, "b");
      withRect(row, 100, 36);

      handleDragStart(ui, dragEvent(rowOf(ui, "R1")));
      handleDrop(ui, dragEvent(row, {}, 102));

      expect(manager.folderView.order.overlay).toEqual(["a", "layer:R1", "b"]);
      expect(manager.folderNameOf("R1")).toBeNull();
    });

    it("places the layer after the entry when the pointer is on the bottom edge", () => {
      const { manager, ui } = folderFixture(["a", "b"]);
      manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
      const row = folderRowOf(ui, "b");
      withRect(row, 100, 36);

      handleDragStart(ui, dragEvent(rowOf(ui, "R1")));
      handleDrop(ui, dragEvent(row, {}, 134));

      expect(manager.folderView.order.overlay).toEqual(["a", "b", "layer:R1"]);
    });

    it("takes the layer into the folder when the pointer is in the middle", () => {
      const { manager, ui } = folderFixture(["a", "b"]);
      manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
      const row = folderRowOf(ui, "b");
      withRect(row, 100, 36);

      handleDragStart(ui, dragEvent(rowOf(ui, "R1")));
      handleDrop(ui, dragEvent(row, {}, 118));

      expect(manager.folderNameOf("R1")).toBe("b");
    });

    it("refuses to put a group into a folder", () => {
      // A group's children are its own sub-layers; a folder groups registry
      // rows. The middle zone is refused, the edges still place it beside.
      const { manager, ui } = folderFixture(["a", "b"]);
      manager.registerLayer({ id: "G1", name: "G1", role: "overlay" });
      ui.c.findLayer = vi.fn(() => ({
        eachLayer: vi.fn(),
        _layers: {},
      }));
      const row = folderRowOf(ui, "b");
      withRect(row, 100, 36);

      handleDragStart(ui, dragEvent(rowOf(ui, "G1")));
      handleDrop(ui, dragEvent(row, {}, 118));

      expect(manager.folderNameOf("G1")).toBeNull();
    });

    it("refuses a group over a folder's member row, with the same sentence", () => {
      // The member row is the same rule reached from the inside: a drop there
      // would join the member's folder, which a group cannot do. The hover
      // must refuse and say why instead of painting the reorder indicator and
      // then dropping the move on the floor.
      const { manager, ui } = folderFixture(["a", "b"]);
      manager.registerLayer({ id: "G1", name: "G1", role: "overlay" });
      ui.c.findLayer = vi.fn(() => ({
        eachLayer: vi.fn(),
        _layers: {},
      }));
      const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
      const member = rowOf(ui, "b1");
      withRect(member, 100, 36);

      handleDragStart(ui, dragEvent(rowOf(ui, "G1")));
      handleDragOver(ui, dragEvent(member, {}, 118));

      expect(showHint).toHaveBeenCalled();
      expect(manager.folderNameOf("G1")).toBeNull();
    });
  });

  describe("commit — a drop runs the controller funnel like any move", () => {
    it("a drop publishes the reorder signal and no layer CHANGE", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const rebuilds: string[] = [];
      const changes: string[] = [];
      ui.events.on(EVENTS.LAYER_VIEW_CHANGED, payload => {
        if (payload.changes.some(hint => hint.kind === "order")) {
          rebuilds.push(orderOf(manager).join(","));
        }
      });
      ui.events.on(EVENTS.LAYER_SHOWN_CHANGED, payload => changes.push(payload.id));

      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      // The signal fires once, after the registry move — a third party
      // scheduling off it reads the finished arrangement. A reorder is not a
      // map-membership change, so no layer-set event follows.
      expect(rebuilds).toEqual(["L1,L0,L2"]);
      expect(changes).toEqual([]);
      // The in-tree subscriber relocated the row: DOM follows the registry.
      expect(
        Array.from(attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM)).map(el =>
          el.getAttribute(CONST.DATA.LAYER_ID),
        ),
      ).toContain("L1");
      const domOrder = Array.from(
        attachedPanel(ui).querySelectorAll(
          `${CONST.SEL.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"]`,
        ),
      ).map(el => el.getAttribute(CONST.DATA.LAYER_ID));
      expect(domOrder).toEqual(orderOf(manager));
      expect(ui.listPanel.dragEntry).toBeNull();
    });

    it("a drop onto the dragged row's own slot commits nothing", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const changes: string[] = [];
      ui.events.on(EVENTS.LAYER_SHOWN_CHANGED, payload => changes.push(payload.id));

      handleDrop(ui, dragEvent(rowOf(ui, "L1")));

      expect(changes).toEqual([]);
      expect(orderOf(manager)).toEqual(["L0", "L1", "L2"]);
    });

    it("a throwing view subscriber cannot interrupt the drop", () => {
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      const changes: string[] = [];
      ui.events.on(EVENTS.LAYER_SHOWN_CHANGED, payload => changes.push(payload.id));
      ui.events.on(EVENTS.LAYER_VIEW_CHANGED, () => {
        throw new Error("observer boom");
      });

      // VIEW_CHANGED is a notification: a consumer failure is recorded, not
      // raised, so the committed order survives and the gesture still retires
      // without waiting for a native dragend.
      handleDrop(ui, dragEvent(rowOf(ui, "L0")));

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(orderOf(manager)).toEqual(["L1", "L0", "L2"]);
      expect(changes).toEqual([]);
      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      expect(rowOf(ui, "L1").classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
    });

    it("a stale session clears with its hover chrome on dragover", () => {
      const { ui } = initFixture({ data: overlays(3) });
      // A session whose entry left the registry without the retire path —
      // the over handler owns its own teardown, not just the drop's.
      ui.listPanel.dragEntry = asDouble<LayerRecord>({ id: "ghost" });
      const rowL0 = rowOf(ui, "L0");
      rowL0.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
      ui.listPanel.lastDragOverItem = rowL0;

      handleDragOver(ui, dragEvent(rowL0));

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(false);
    });

    it("a stale session clears with its hover chrome on drop", () => {
      const { ui } = initFixture({ data: overlays(3) });
      ui.listPanel.dragEntry = asDouble<LayerRecord>({ id: "ghost" });
      const rowL0 = rowOf(ui, "L0");
      rowL0.classList.add(CONST.CLASSES.DRAG_OVER_BOTTOM);
      ui.listPanel.lastDragOverItem = rowL0;

      handleDrop(ui, dragEvent(rowL0));

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      expect(rowL0.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(false);
    });

    it("unregistering the dragged layer cancels the gesture on the spot", () => {
      // The retire path does not wait for the next dragover/drop to notice:
      // the source row is leaving the panel, and a native dragend off a
      // detached source cannot be relied on to bubble back.
      const { manager, ui } = initFixture({ data: overlays(3) });
      handleDragStart(ui, dragEvent(rowOf(ui, "L1")));
      expect(rowOf(ui, "L1").classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
      const rowL0 = rowOf(ui, "L0");
      rowL0.classList.add(CONST.CLASSES.DRAG_OVER_TOP);

      manager.unregisterLayer("L1");

      expect(ui.listPanel.dragEntry).toBeNull();
      expect(ui.listPanel.lastDragOverItem).toBeNull();
      const chrome = attachedPanel(ui).querySelectorAll(
        `.${CONST.CLASSES.DRAGGING}, .${CONST.CLASSES.DRAG_OVER_TOP}, .${CONST.CLASSES.DRAG_OVER_BOTTOM}`,
      );
      expect(chrome.length).toBe(0);
    });

    it("toggleFold repaints the mounted rows instead of rebuilding them", () => {
      // A fold changes only which rows an ancestor hides, never the row set:
      // the nodes (and the focus, panel anchors and drag session living in
      // them) must survive the gesture in both directions.
      const { manager, ui } = initFixture({ data: overlays(2) });
      const panel = attachedPanel(ui);
      const before = Array.from(panel.children);
      const roleRow = panel.querySelector(
        `.${CONST.CLASSES.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
      )!;

      toggleFold(ui, ROLE.OVERLAY);
      expect(Array.from(panel.children)).toEqual(before);
      expect(roleRow.classList.contains(CONST.CLASSES.FOLDED)).toBe(true);

      toggleFold(ui, ROLE.OVERLAY);
      expect(Array.from(panel.children)).toEqual(before);
      expect(roleRow.classList.contains(CONST.CLASSES.FOLDED)).toBe(false);
      expect(orderOf(manager)).toEqual(["L0", "L1"]);
    });
  });
});

describe("showReorderBlockedHint", () => {
  it("hints once per cooldown window", () => {
    const showHint = vi.fn();
    const ui = {
      config: { name: "LayerControl" },
      translate: (k: string) => k,
      c: {
        map: {
          foliplus: { hint: { set: showHint, clear: vi.fn(), registerIcon: vi.fn() } },
        },
      },
      listPanel: {
        lastDragHintAt: 0,
        dragEntry: null,
        lastDragOverItem: null,
        foldedRoles: {},
        checkedCount: {},
      },
    } as unknown as LayerUI;

    showReorderBlockedHint(ui);
    expect(showHint).toHaveBeenCalledTimes(1);
    expect(showHint).toHaveBeenCalledWith("LayerControl", "", "same_role_only", {
      duration: expect.anything(),
    });

    // A second attempt inside the cooldown window stays silent.
    showReorderBlockedHint(ui);
    expect(showHint).toHaveBeenCalledTimes(1);
  });
});

describe("layer drop on a folder row — hover chrome", () => {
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

  /** A layer group layer stub, so isGroupDrag answers true. */
  const groupLayerFixture = () => ({
    options: {},
    eachLayer: vi.fn(),
    _layers: {},
    addLayer: vi.fn(),
    getLayers: vi.fn(() => []),
  });

  it("marks the middle zone of a folder row as a join target", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));
    const dataTransfer = { dropEffect: "" };

    handleDragOver(ui, dragEvent(row, dataTransfer, 118));

    // The middle third joins the folder: the move is allowed and the row
    // paints the INTO marker.
    expect(dataTransfer.dropEffect).toBe("move");
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(true);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });

  it("marks the top third of a folder row as a before-target", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(row, {}, 102));

    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)).toBe(true);
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(false);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });

  it("marks the bottom third of a folder row as an after-target", () => {
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({ id: "R1", name: "R1", role: "overlay" });
    const row = folderRowOf(ui, "b");
    withRect(row, 100, 36);
    handleDragStart(ui, dragEvent(rowOf(ui, "R1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(row, {}, 134));

    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)).toBe(true);
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(false);
    expect(ui.listPanel.lastDragOverItem).toBe(row);
  });

  it("refuses a group on a folder row's middle zone and names the reason", () => {
    // A group's children are its own sub-layers; the middle zone would
    // join the folder, so the hover refuses with the same sentence the drop
    // uses, instead of painting a join marker the drop would then veto.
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

    expect(showHint).toHaveBeenCalled();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });

  it("refuses a group on another group's middle zone", () => {
    // Two layer groups never nest: the middle zone is the "into" gesture and
    // it is refused by name, while the edges still reorder the group.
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
    withRect(row, 100, 36);
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(rowOf(ui, "G1"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(row, {}, 118));

    expect(showHint).toHaveBeenCalledWith(ui.config.name, "", ui.translate("no_nest"), {
      duration: expect.anything(),
    });
    expect(ui.listPanel.lastDragOverItem).toBeNull();
    expect(row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)).toBe(false);
  });

  it("refuses a folder drag over a group row and names the reason", () => {
    // A folder branch and a group row are different kinds of entry; a
    // folder cannot adopt a group, so the hover answers with the
    // dedicated sentence instead of reading as a silent dead drop.
    const { manager, ui } = folderFixture(["a", "b"]);
    manager.registerLayer({
      id: "G1",
      name: "G1",
      role: "overlay",
      layer: groupLayerFixture(),
    });
    const showHint = vi.spyOn(ui.c.map.foliplus.hint, "set");
    handleDragStart(ui, dragEvent(folderRowOf(ui, "a"), { effectAllowed: "" }));

    handleDragOver(ui, dragEvent(rowOf(ui, "G1"), {}, 0));

    expect(showHint).toHaveBeenCalled();
    expect(ui.listPanel.lastDragOverItem).toBeNull();
  });
});
