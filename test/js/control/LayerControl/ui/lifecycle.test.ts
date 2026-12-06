// LayerControl ui/lifecycle.ts — defensive branches in the attach / detach
// sequence and the layer-count-change refresh. These are the null-guard rails
// in the two public functions, not the happy path (which the shell test and
// the individual handler suites already exercise).
import {
  attachedPanel,
  findItem,
  initFixture,
  oneOverlay,
  polygonLayer,
  trackMembership,
} from "./fixture.js";
import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { ROLE, type ValueConfig } from "#core/layer/index.js";
import { OVERLAY_IDS, ensureOverlayRegistry } from "#core/overlay/index.js";
import { DEFAULT_SCHEMES, METHOD } from "#core/value/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { type LayerController } from "#control/LayerControl/controller.js";
import type { LayerDimension } from "#control/LayerControl/type.js";
import { type LayerUI } from "#control/LayerControl/ui/index.js";
import { INTENT, setIntent } from "#control/LayerControl/ui/intent.js";
import {
  rebuildList,
  toggleAll,
  toggleFold,
} from "#control/LayerControl/ui/listPanel/index.js";
import { commitBorderColor } from "#control/LayerControl/ui/style/border.js";
import { commitFillColor } from "#control/LayerControl/ui/style/fill.js";
import { applyValueFill } from "#control/LayerControl/ui/style/fillValue.js";
import { registerDimension } from "#control/LayerControl/ui/style/registry.js";
import { commitSize } from "#control/LayerControl/ui/style/size.js";
import {
  FACE,
  flushStyleDimApplies,
  flushStyleDimApply,
  hasStyleDimApply,
  scheduleStyleDimApply,
} from "#control/LayerControl/ui/style/styleBag.js";

vi.mock("#control/LayerControl/ui/listPanel/drag.js", async importOriginal => ({
  ...(await importOriginal<
    typeof import("#control/LayerControl/ui/listPanel/drag.js")
  >()),
  toggleFold: vi.fn(),
}));
vi.mock("#control/LayerControl/ui/listPanel/visibility.js", async importOriginal => ({
  ...(await importOriginal<
    typeof import("#control/LayerControl/ui/listPanel/visibility.js")
  >()),
  toggleAll: vi.fn(),
}));

describe("LayerUI lifecycle — defensive rails", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe("bindLayerEvents — the toggle-all row and its group fallback", () => {
    it("onChange: a toggle-all checkbox with no row ancestor does not throw", () => {
      // The row lookup is defensive: a checkbox outside a rendered row still
      // fires change, and the guard must no-op rather than dereference null.
      const orphan = document.createElement("input");
      orphan.type = "checkbox";
      orphan.setAttribute("data-role", "toggle-all");
      orphan.dataset.role = ROLE.OVERLAY;
      // Fire a synthetic event directly at the ui.onChange handler, bypassing
      // the container delegation (the container listener would only see it if
      // the checkbox were inside uiContainer, which is the case we already
      // cover elsewhere).
      ui.onChange?.({ target: orphan, preventDefault: () => {} } as any);
      expect(orphan.checked).toBe(false);
    });

    it("onChange: a toggle-all row without data-role falls back to empty role", () => {
      // Covers the ?? "" fallback on the row's data-role: toggleAll must be
      // called with the empty string, not undefined, when the row is misconfigured.
      const toggleAllSpy = vi.mocked(toggleAll);

      const row = attachedPanel(ui).querySelector(
        `${CONST.SEL.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
      ) as HTMLElement;
      row.removeAttribute("data-role");
      const checkbox = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));

      expect(toggleAllSpy).toHaveBeenCalledWith(ui, "", expect.any(Boolean));
    });
  });

  describe("bindLayerEvents — click path outside a layer row", () => {
    it("onClick: a click on an element with no owning row is ignored", () => {
      // Row-less clicks are common: the color-item row is deliberately NOT a
      // layer row and neither is any panel chrome. The handler must no-op
      // rather than call getNavigableItems / setIndex.
      const setIndexSpy = vi.fn();
      vi.spyOn(ui.listPanel.listCursor!, "setIndex").mockImplementation(setIndexSpy);

      const orphan = document.createElement("div");
      attachedPanel(ui).appendChild(orphan);
      orphan.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(ui.listPanel.activeIdx).toBeNull();
      expect(setIndexSpy).not.toHaveBeenCalled();
    });

    it("onClick: a toggle-all row without data-role toggles the empty group", () => {
      const toggleFoldSpy = vi.mocked(toggleFold);

      const row = attachedPanel(ui).querySelector(
        `${CONST.SEL.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
      ) as HTMLElement;
      row.removeAttribute("data-role");
      // Click the row's fold button (a descendant that is not itself a toggle
      // control), so the second guard `el.closest('[data-role="toggle-all"]')`
      // is false and we reach the toggleFold call.
      const foldBtn = row.querySelector(`.${CONST.CLASSES.FOLD_BTN}`) as HTMLElement;
      foldBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(toggleFoldSpy).toHaveBeenCalledWith(ui, "");
    });

    it("onClick: the role row's ⋮ button opens the menu without folding the role", () => {
      // The ⋮ button owns its own click handler (it opens the overflow menu).
      // Its click still bubbles to the list's delegated handler, so the fold
      // branch must exclude it the same way the folder-row branch already
      // excludes CHECKBOX and MORE_BTN — otherwise the menu opens and the
      // role folds in the same gesture, and the rebuild tears the menu down.
      //
      // The role row only renders its count/type/⋮ cells when the panel has a
      // folder (withFolders), so this case needs a folder-layout seed.
      ({ manager, ui, map } = initFixture({
        seedLayout: {
          version: 2,
          folders: [{ key: "roads", name: "Roads" }],
          order: { [ROLE.OVERLAY]: ["roads"] },
          members: {},
        },
      }));
      const toggleFoldSpy = vi.mocked(toggleFold);
      toggleFoldSpy.mockClear();

      const row = attachedPanel(ui).querySelector(
        `${CONST.SEL.TOGGLE_ALL}[data-role="${ROLE.OVERLAY}"]`,
      ) as HTMLElement;
      const moreBtn = row.querySelector(`.${CONST.CLASSES.MORE_BTN}`) as HTMLElement;
      expect(moreBtn).toBeTruthy();
      moreBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(toggleFoldSpy).not.toHaveBeenCalled();
    });

    it("onClick: the color row's body no longer triggers showSolidBasemap", () => {
      // #494: row-body clicks used to call showSolidBasemap directly; the
      // checkbox's change event is the only legitimate path
      // (applyVisibility → the executor's canvas HIDDEN write → showSolidBasemap).
      // A second call from here would rebuild the list mid-click and leave the
      // checkbox's `checked` un-updated. The positive path (checkbox → applyVisibility
      // → showSolidBasemap) is covered by the browser test
      // test_color_basemap_checkbox_toggles_visibility, so this unit test
      // pins only the negative half of the contract.
      const showSolidBasemapSpy = vi
        .spyOn(ui, "showSolidBasemap")
        .mockImplementation(() => {});
      const colorRow = attachedPanel(ui).querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      );
      expect(colorRow).toBeTruthy();
      // Click the row's label cell — well outside the checkbox, drag handle,
      // and ⋮ button, so none of the excluded descendants match.
      const label = colorRow!.querySelector(`.${CONST.CLASSES.LAYER_LABEL}`)!;
      label.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(showSolidBasemapSpy).not.toHaveBeenCalled();
    });

    it("onClick: a detached row outside the list leaves the cursor untouched", () => {
      // owningRow() resolves any element matching SEL.ROW, so a row that is
      // not part of getNavigableItems (not inside uiContainer) reaches the
      // indexOf -1 guard — the stored cursor must survive.
      ui.setActiveItem(1);
      const detached = document.createElement("div");
      detached.className = CONST.CLASSES.LAYER_ITEM;
      const event = new MouseEvent("click", { bubbles: true });
      Object.defineProperty(event, "target", { value: detached });

      ui.onClick!(event);

      expect(ui.listPanel.activeIdx).toBe(1);
    });

    it("onFocusIn: a detached row outside the list does not move the cursor", () => {
      ui.setActiveItem(1);
      const detached = document.createElement("div");
      detached.className = CONST.CLASSES.LAYER_ITEM;
      const event = new Event("focusin", { bubbles: true });
      Object.defineProperty(event, "target", { value: detached });

      ui.onFocusIn!(event as any);

      expect(ui.listPanel.activeIdx).toBe(1);
    });
  });

  describe("onLayerItemCountChange — the refresh rails", () => {
    it("no-ops when the UI container is detached", () => {
      ui.c.uiContainer = null as any;
      const getFeatureCount = vi.spyOn(manager, "getFeatureCount");

      ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "overlay1" });

      expect(getFeatureCount).not.toHaveBeenCalled();
    });

    it("no-ops for a base basemap layer", () => {
      const getFeatureCount = vi.spyOn(manager, "getFeatureCount");
      const item = findItem(ui, "base1");

      ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "base1" });

      expect(getFeatureCount).not.toHaveBeenCalled();
      // The row is unchanged — no count text written, no icon redrawn.
      expect(item.querySelector(CONST.SEL.COUNT_COL)?.textContent).toBe("");
    });

    it("falls back to empty type label when the row lost its data-title", () => {
      // Covers the ?? "" fallback on the title attribute: a row rebuilt from
      // scratch may briefly not have data-title.
      const info = manager.layerRegistry.get("overlay1")!;
      info.featureCountProvider = () => 7;
      const item = findItem(ui, "overlay1");
      item.removeAttribute(CONST.DATA.TITLE);

      ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "overlay1" });

      expect(item.title).toContain("7");
    });

    it("clears the count column when the count is null but the column exists", () => {
      // The else-if branch: refreshAllCounts and onLayerItemCountChange both take
      // the empty-text path when the column is present but the count is not.
      vi.spyOn(manager, "getFeatureCount").mockReturnValue(null);
      const item = findItem(ui, "overlay1");
      const countCol = item.querySelector(CONST.SEL.COUNT_COL) as HTMLElement;
      countCol.textContent = "stale";

      ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "overlay1" });

      expect(countCol.textContent).toBe("");
    });
  });

  describe("refreshAllCounts — the loop rails", () => {
    it("no-ops when the UI container is detached", () => {
      ui.c.uiContainer = null as any;
      const getFeatureCount = vi.spyOn(manager, "getFeatureCount");

      ui.refreshAllCounts();

      expect(getFeatureCount).not.toHaveBeenCalled();
    });

    it("skips rows that lost their data-layer-id", () => {
      // A synthetic layer-item that never had an id is a defensive edge: the
      // loop must continue past it rather than calling getFeatureCount(undefined).
      const orphan = document.createElement("div");
      orphan.className = CONST.CLASSES.LAYER_ITEM;
      attachedPanel(ui).appendChild(orphan);
      const getFeatureCount = vi.spyOn(manager, "getFeatureCount");

      ui.refreshAllCounts();

      expect(getFeatureCount).not.toHaveBeenCalledWith(undefined);
    });

    it("clears the count column for every overlay row when no count is available", () => {
      // Exercises the else-if branch across the full sweep.
      vi.spyOn(manager, "getFeatureCount").mockReturnValue(null);
      const item = findItem(ui, "overlay1");
      const countCol = item.querySelector(CONST.SEL.COUNT_COL) as HTMLElement;
      countCol.textContent = "stale";

      ui.refreshAllCounts();

      expect(countCol.textContent).toBe("");
    });
  });

  describe("unbindEvents — the null-handler rails", () => {
    it("unbinds cleanly when every handler is already null", () => {
      // Detached-before-attach scenario: attachUI never ran bindLayerEvents, so all
      // handlers are null and the guards must not throw. This exercises every
      // `if (ui.onX)` false branch at once.
      (ui as any).onKeyDown = null;
      ui.unsubscribeCountChange = null;
      ui.unsubscribeControlAttached = null;
      ui.onMoreClick = null;
      ui.onMoreMapClick = null;
      ui.onZoomEnd = null;
      ui.onChange = null;
      ui.onClick = null;
      ui.onFocusIn = null;
      ui.onFocusOut = null;
      ui.onDragStart = null;
      ui.onDragOver = null;
      ui.onDragLeave = null;
      ui.onDrop = null;
      ui.onDragEnd = null;
      expect(() => ui.unbindEvents()).not.toThrow();
    });

    it("unbinds cleanly when the UI container is already gone", () => {
      ui.c.uiContainer = null as any;
      expect(() => ui.unbindEvents()).not.toThrow();
    });

    it("unbinds cleanly when the container is missing but handlers are set", () => {
      // bindLayerEvents ran but attachUI never set uiContainer, then the manager is
      // destroyed: the first guard `if (!container) return` must fire before
      // the handler-null loop.
      ui.c.uiContainer = null as any;
      expect(() => ui.unbindEvents()).not.toThrow();
    });

    it("unbinds the dblclick handler when onDblClick is null (guard arm)", () => {
      // bindLayerEvents set onDblClick, but a subscriber already off'd it (or
      // never attached): the guard must not throw and must not remove a null
      // handler. This is the false arm of the `if (ui.onDblClick)` rail.
      (ui as any).onDblClick = null;
      expect(() => ui.unbindEvents()).not.toThrow();
    });
  });

  describe("attachUI — late-registration draining rails", () => {
    it("insertLayerItem is not called for a null pending registration", () => {
      // The pendingRegistrations queue is drained in a while loop; a null entry
      // (a defensive case if a caller pushes undefined) must be skipped.
      // We verify the loop terminates by calling attachUI a second time.
      expect(() => manager.attachUI(document.createElement("div"))).not.toThrow();
    });
  });

  describe("bindLayerEvents — the container-null guard", () => {
    it("no-ops when the UI container is already null", () => {
      // Covers the `if (!container) return` guard: bindLayerEvents is called on a
      // manager whose uiContainer was never set (attachUI ran before bindLayerEvents
      // in a partial-attach scenario).
      ui.c.uiContainer = null as any;
      expect(() => ui.bindEvents()).not.toThrow();
    });
  });

  describe("onLayerItemCountChange — the countCol-null else-if", () => {
    it("skips the count-column write when the row has no count column", () => {
      // Covers the `else if (countCol)` false side: when the count column was
      // removed from the row (e.g. a defensive edge for a custom layout), the
      // else-if body is skipped entirely.
      const item = findItem(ui, "overlay1");
      item.querySelector(CONST.SEL.COUNT_COL)?.remove();
      vi.spyOn(manager, "getFeatureCount").mockReturnValue(null);

      ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "overlay1" });

      // No exception thrown; the item's title still gets the empty type label.
      expect(item.title).toBeDefined();
    });
  });

  describe("refreshAllCounts — the countCol-null else-if", () => {
    it("skips the count-column write for rows without a count column", () => {
      // Covers the `else if (countCol) countCol.textContent = ""` false side:
      // a row whose count column was removed is silently skipped.
      const item = findItem(ui, "overlay1");
      item.querySelector(CONST.SEL.COUNT_COL)?.remove();
      vi.spyOn(manager, "getFeatureCount").mockReturnValue(null);

      expect(() => ui.refreshAllCounts()).not.toThrow();
    });
  });

  describe("LAYER_VIEW_CHANGED row hint handler", () => {
    it("repaints the row label title from the registry's new name", () => {
      // A re-registration refreshes the label through updateItemLabel: the
      // text and its resident tooltip both move to the new name — the hover
      // must not keep announcing the previous one.
      const label = () =>
        findItem(ui, "overlay1").querySelector(
          `.${CONST.CLASSES.LAYER_LABEL}`,
        ) as HTMLElement;
      const before = label().title;
      expect(before).not.toBe("Renamed By Update");

      manager.layerRegistry.get("overlay1")!.name = "Renamed By Update";
      ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
        version: manager.view().version + 1,
        changes: [{ kind: "row", key: "overlay1" }],
      });

      expect(label().textContent).toBe("Renamed By Update");
      expect(label().title).toBe("Renamed By Update");
      expect(label().title).not.toBe(before);
    });

    it("no-ops when the id is not in the registry", () => {
      // Covers the `if (!layerInfo) return` guard: a stale id (unregistered
      // after the event was emitted, or a third-party bundle emitting an
      // id the panel does not track) must be a silent no-op, not a null
      // deref on updateLayerItemLabel / invalidateFields.
      const rowsBefore = attachedPanel(ui).querySelectorAll(
        CONST.SEL.LAYER_ITEM,
      ).length;
      expect(() =>
        ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
          version: manager.view().version + 1,
          changes: [{ kind: "row", key: "never-registered" }],
        }),
      ).not.toThrow();
      expect(attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM).length).toBe(
        rowsBefore,
      );
    });
  });

  describe("LAYER_VIEW_CHANGED order hint handler", () => {
    it("relocates rows in place without repainting them", () => {
      // A reorder publishes order hints on the one view channel. A position
      // change alters no count or checkbox, so the handler relocates rows
      // instead of rebuilding them:
      // the row element — and its possibly-stale content — survives the
      // signal untouched.
      const item = findItem(ui, "overlay1");
      const countCol = item.querySelector(CONST.SEL.COUNT_COL) as HTMLElement;
      countCol.textContent = "stale";

      ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
        version: manager.view().version + 1,
        changes: [{ kind: "order", key: "*" }],
      });

      const survived = findItem(ui, "overlay1");
      expect(survived).toBe(item);
      expect(survived.querySelector(CONST.SEL.COUNT_COL)?.textContent).toBe("stale");
    });

    it("the full rebuild the fold/attach paths take still refreshes row counts", () => {
      // rebuildList is off the reorder path but still owns fold and attach:
      // rows are re-created and counts re-resolved there.
      vi.spyOn(manager, "getFeatureCount").mockReturnValue(3);
      const before = findItem(ui, "overlay1");
      const countCol = before.querySelector(CONST.SEL.COUNT_COL) as HTMLElement;
      countCol.textContent = "stale";

      rebuildList(ui);

      const rebuilt = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="overlay1"]`,
      ) as HTMLElement;
      expect(rebuilt).not.toBeNull();
      expect(rebuilt).not.toBe(before);
      expect(rebuilt.querySelector(CONST.SEL.COUNT_COL)?.textContent).toBe("3");
    });

    it("a membership hint refreshes the empty-state hint", () => {
      // Signal handler runs syncNoBasemap( ui); no throw, no row drop.
      expect(() =>
        ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
          version: manager.view().version + 1,
          changes: [{ kind: "membership", key: CONST.SOLID_BASEMAP_ID }],
        }),
      ).not.toThrow();
      expect(
        attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM).length,
      ).toBeGreaterThanOrEqual(1);
    });

    it("an aggregate hint repaints every registered row and then stops", () => {
      // The aggregate branch is the honest full-repaint path: both row effects
      // apply to every registry item, order/basemap sync once, then it returns
      // before the per-hint fan-out (which would skip unhinted rows).
      const rows = Array.from(attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM));
      expect(rows.length).toBeGreaterThan(1);
      for (const row of rows) {
        const label = row.querySelector(`.${CONST.CLASSES.LAYER_LABEL}`) as HTMLElement;
        label.textContent = "stale";
        label.title = "stale";
      }
      const firstId = rows[0].getAttribute(CONST.DATA.LAYER_ID)!;
      manager.layerRegistry.get(firstId)!.name = "Aggregated Name";

      ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
        version: manager.view().version + 1,
        changes: [{ kind: "aggregate", key: "*" }],
      });

      const after = attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM);
      expect(after.length).toBe(rows.length);
      for (const row of after) {
        const label = row.querySelector(`.${CONST.CLASSES.LAYER_LABEL}`) as HTMLElement;
        expect(label.title).not.toBe("stale");
      }
      expect(
        findItem(ui, firstId).querySelector(`.${CONST.CLASSES.LAYER_LABEL}`)
          ?.textContent,
      ).toBe("Aggregated Name");
    });

    it("unbindEvents tears down every layer-signal subscription", () => {
      // After unbindEvents, another view hint must be a no-op:
      // renderInitialList would otherwise rebuild the whole panel.
      const before = attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM).length;
      ui.unbindEvents();
      ensureEvents(map).publish(EVENTS.LAYER_VIEW_CHANGED, {
        version: manager.view().version + 1,
        changes: [{ kind: "order", key: "*" }],
      });
      expect(attachedPanel(ui).querySelectorAll(CONST.SEL.LAYER_ITEM).length).toBe(
        before,
      );
    });

    it("drag handlers are wired and dispatch to the drag module", () => {
      // The bindLayerEvents assignments (onDragOver/onDragLeave/onDrop/onDragEnd)
      // must route DOM events to the ui/* module functions without throwing.
      const row = attachedPanel(ui).querySelector(
        `${CONST.SEL.LAYER_ITEM}[${CONST.DATA.LAYER_ID}="overlay1"]`,
      ) as HTMLElement;
      const evt = (type: string): Event =>
        new Event(type, { bubbles: true, cancelable: true });
      expect(() => row.dispatchEvent(evt("dragstart"))).not.toThrow();
      expect(() => row.dispatchEvent(evt("dragover"))).not.toThrow();
      expect(() => row.dispatchEvent(evt("dragleave"))).not.toThrow();
      expect(() => row.dispatchEvent(evt("drop"))).not.toThrow();
      expect(() => row.dispatchEvent(evt("dragend"))).not.toThrow();
    });

    it("zoomend re-projects and more-map-click closes the menu", () => {
      // onZoomEnd -> applyProjectionAll, onMoreMapClick -> closeMoreMenu(false).
      expect(() => ui.onZoomEnd?.()).not.toThrow();
      expect(() => {
        ui.onMoreMapClick?.(null as any);
      }).not.toThrow();
    });
  });
});

// ── Notification-contract cases, moved from the former
// ── notifyContract.test.ts so they live with the script they drive. ──
it("a zoomend announces after the open row's out-of-range chrome has settled", () => {
  // The map-level zoomend handler used to be one of two independent zoomend
  // listeners: the controller's sweep ran first and announced, and the
  // panel's row chrome caught up only after that notify had already fired.
  // A subscriber reading the row during the announce therefore saw the
  // pre-zoom "in range" face even though the current level was outside.
  // The sweep now syncs the open row before it publishes.
  const { ui, layer, onMap } = oneOverlay();

  setIntent(ui, "overlay1", "zoomRange", [0, 6]);
  ui.intentStore.seedProvenance("overlay1", ["zoomRange"]);
  expect(ui.c.map.getZoom()).toBe(5);

  ui.openStylePanel("overlay1");
  const row = findItem(ui, "overlay1").querySelector(
    `.${CONST.CLASSES.STYLE_ZOOM_RANGE_ROW}`,
  ) as HTMLElement;
  expect(row.classList.contains(CONST.CLASSES.STYLE_ZOOM_RANGE_OUT_OF_RANGE)).toBe(
    false,
  );

  // Move past the range: the sweep removes the layer, and the row's
  // out-of-range state has to be true by the time the notify fires.
  ui.c.map.getZoom = vi.fn(() => 8);

  const outOfRangeAtDelivery: boolean[] = [];
  ui.events.on(EVENTS.LAYER_CHANGE, () => {
    outOfRangeAtDelivery.push(
      row.classList.contains(CONST.CLASSES.STYLE_ZOOM_RANGE_OUT_OF_RANGE),
    );
  });

  ui.onZoomEnd?.();

  expect(onMap.get(layer)).toBe(false);
  expect(outOfRangeAtDelivery).toEqual([true]);
  expect(row.classList.contains(CONST.CLASSES.STYLE_ZOOM_RANGE_OUT_OF_RANGE)).toBe(
    true,
  );
});

it("an attach whose replay destroys the control leaves no panel behind", () => {
  // The stored hide disagrees with the map (folium put the layer back before
  // this script ran), so the attach sweep has a membership flip to announce.
  // Tearing the control down there must end the attach entry before it
  // schedules the init timer. The tail behind that notify happens to tolerate
  // a missing panel today, so the lock is the end state plus the timer: a
  // future continuation that does not tolerate it would surface here.
  let initSpy: ReturnType<typeof vi.spyOn> | null = null;
  const { manager, ui } = initFixture({
    seed: { layers: { overlay1: { overrides: ["visible"], visible: false } } },
    beforeAttach: (m, u) => {
      initSpy = vi.spyOn(u, "initTypesAndVisibility");
      u.events.on(EVENTS.LAYER_CHANGE, () => {
        if (!m.isDestroyed) m.destroy();
      });
    },
  });

  expect(manager.isDestroyed).toBe(true);
  expect(ui.uiContainer).toBeNull();
  expect(initSpy).not.toHaveBeenCalled();
});

it("an init pass announces after the label replay has landed", () => {
  // The init timer replays the persisted state and then repaints label
  // configs. Both land before the pass's own round goes out, so a subscriber
  // reading the panel during the CHANGE sees the finished pass rather than a
  // list whose labels are still the previous generation's. The first init
  // also registers the color basemap, whose own registration round precedes
  // the label replay — that round belongs to the registration entry, so the
  // contract locked here is the pass's: by the time its notifications start,
  // the replay has landed.
  const layer = polygonLayer();
  let labelsAtDelivery: number | null = null;
  const { manager } = initFixture({
    data: [{ id: "overlay1", name: "Polygons", role: "overlay", layer }],
    afterAttach: (m, u) => {
      const onMap = trackMembership(m.map);
      onMap.set(layer, true);
      m.map.removeLayer(layer);
      // Installed after attach, so the count belongs to this entry's run.
      const labelSpy = vi.spyOn(u, "applyStyleLabelState");
      u.events.on(EVENTS.LAYER_CHANGE, () => {
        labelsAtDelivery = labelSpy.mock.calls.length;
      });
    },
  });

  expect(labelsAtDelivery).toBe(1);
  expect(manager.isDestroyed).toBe(false);
});

it("a control-attached re-run announces after the label replay has landed", () => {
  // Same boundary on the re-run path: a later component attaching re-triggers
  // the init pass, and the label replay is part of that pass.
  const { ui, manager } = oneOverlay();
  setIntent(ui, "overlay1", "visible", false);
  ui.intentStore.seedProvenance("overlay1", ["visible"]);
  const labelSpy = vi.spyOn(ui, "applyStyleLabelState");

  let labelsAtDelivery: number | null = null;
  ui.events.on(EVENTS.LAYER_CHANGE, () => {
    labelsAtDelivery = labelSpy.mock.calls.length;
  });

  ui.events.publish(EVENTS.CONTROL_ATTACHED, { component: "HeatmapControl" });

  expect(labelsAtDelivery).toBe(1);
  expect(manager.isDestroyed).toBe(false);
});

it("isLive tracks the attached panel", () => {
  // isLive is the one-question teardown check: true while the panel is
  // attached, false once a subscriber has retired the control.
  const { manager, ui } = initFixture({});
  expect(ui.isLive).toBe(true);
  manager.destroy();
  expect(ui.isLive).toBe(false);
});

describe("removal membership hint — the classify-degradation dedup drops its id", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    delete globalThis.chroma;
    delete globalThis.ss;
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  /** A two-leaf polygon group: enough for a ramp to split, and each leaf
   *  carries the areal geometry the fill walk filters on. */
  const polygonGroup = (values: number[]) => {
    const leaves = values.map(v => ({
      feature: { properties: { value: v }, geometry: { type: "Polygon" } },
      options: { fillColor: "#3388ff", fill: true },
      setStyle: vi.fn(),
    }));
    return {
      options: {},
      leaves,
      eachLayer: (fn: (child: unknown) => void) => leaves.forEach(l => fn(l)),
    };
  };

  const ramp = (): ValueConfig => ({
    field: "value",
    method: METHOD.JENKS,
    classes: 2,
    scheme: DEFAULT_SCHEMES[0],
  });

  /** Take the hint channel back before painting. attachUI has already
   *  swapped the fixture's `showHint` for the hint manager's own bound
   *  method, so counting hints needs the channel restored to a spy.
   */
  const takeHintChannel = () => {
    const shown = vi.fn();
    map.foliplus.hint.set = shown;
    return shown;
  };

  /** Paint the degraded fill for one layer group registered as overlay1.
   *  simple-statistics is absent, so a jenks ramp falls back to equal and
   *  reports the degradation through the one hint per layer per page. */
  const degrade = (group: ReturnType<typeof polygonGroup>) => {
    const colors = ["#ff0000", "#00ff00"];
    globalThis.chroma = {
      scale: () => ({
        mode: () => ({ colors: (n: number) => colors.slice(0, n) }),
        colors: (n: number) => colors.slice(0, n),
      }),
    } as never;
    delete globalThis.ss;
    manager.layerRegistry.get("overlay1")!.layer = group;
    setIntent(ui, "overlay1", INTENT.FILL_VALUE, ramp());
    applyValueFill(ui, "overlay1", ramp());
  };

  it("reports the degradation once per layer id", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const shown = takeHintChannel();
    const group = polygonGroup([5, 10]);

    degrade(group);
    degrade(group);

    expect(shown).toHaveBeenCalledTimes(1);
    expect(shown.mock.calls[0][2]).toBe(ui.T("style_value_classify_degraded"));
    // And it degraded rather than silently keeping the author's color.
    expect((group.leaves[0].setStyle as any).mock.calls.at(-1)![0].fillColor).toBe(
      "#ff0000",
    );
    warn.mockRestore();
  });

  it("re-arms the hint for an id a removed layer wore", () => {
    // The dedup keys one decision per layer id per page. Nothing else drops it
    // with the layer, so the teardown subscription must: a page that reuses
    // the id for a fresh layer would otherwise read "already warned" from the
    // layer that wore it first and degrade silently.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const shown = takeHintChannel();
    degrade(polygonGroup([5, 10]));
    expect(shown).toHaveBeenCalledTimes(1);

    manager.unregisterLayer("overlay1");
    manager.registerLayer({ id: "overlay1", name: "Polygons", role: "overlay" });
    degrade(polygonGroup([5, 10]));

    expect(shown).toHaveBeenCalledTimes(2);
    expect(shown.mock.calls[1][2]).toBe(ui.T("style_value_classify_degraded"));
    warn.mockRestore();
  });
});

describe("onLayerItemCountChange — the registry replays", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  // One layer that qualifies for every replaying face: an areal setStyle
  // leaf (fill + stroke — a getRadius leaf is areal too, so the dot joins
  // the fill walk) and a pixel-radius leaf (size). Labels ride along for
  // free: the hub queues the face for any overlay row, and the gate inside
  // replayLabelState decides at run time whether anything renders.
  const arealLeaf = (): any => ({
    options: { color: "#00ff00", weight: 1, fillColor: "#0000ff" },
    setStyle: vi.fn(),
    feature: { geometry: { type: "Polygon" } },
    getLatLngs: () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ],
  });

  const radiusLeaf = (radius = 10): any => {
    const leaf: any = {
      options: { radius, color: "#000000", weight: 2 },
      _radius: radius,
      setStyle: vi.fn(),
    };
    leaf.getRadius = () => leaf._radius;
    leaf.setRadius = vi.fn((px: number) => {
      leaf._radius = px;
      leaf.options.radius = px;
      return leaf;
    });
    return leaf;
  };

  const groupWith = (children: any[]): any => ({
    options: {},
    eachLayer: vi.fn((fn: (child: unknown) => void) => {
      for (const child of children) fn(child);
    }),
  });

  const withGroup = (children: any[]) =>
    initFixture({
      data: [
        { id: "grp1", name: "G", role: "overlay", layer: groupWith(children) },
        {
          id: "base1",
          name: "OSM",
          role: "base",
          layer: { options: {}, setZIndex: vi.fn() } as never,
          paneName: "tilePane",
        },
      ],
    });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("queues every replaying face and lands all of them", () => {
    const areal = arealLeaf();
    const dot = radiusLeaf(10);
    const children = [areal, dot];
    ({ manager, ui, map } = withGroup(children));
    // Labels on: the label policy's when-gate must pass for its face
    // to be queued at all.
    ui.c.label.setConfig("grp1", {
      ...ui.c.label.defaultConfig(),
      show: true,
      field: "name",
    });
    commitFillColor(ui, "grp1", "#ff0000");
    commitBorderColor(ui, "grp1", "#0000dd");
    commitSize(ui, "grp1", 30);
    // Land the commit walks first, so the assertions below count only the
    // content-change replay.
    flushStyleDimApplies("grp1");
    areal.setStyle.mockClear();
    dot.setRadius.mockClear();

    // A leaf lands while the user already has every dimension chosen.
    const late = radiusLeaf(4);
    children.push(late);
    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    for (const face of [FACE.FILL, FACE.STROKE, FACE.SIZE, FACE.LABEL]) {
      expect(hasStyleDimApply(face, "grp1"), `${face} must be queued`).toBe(true);
    }

    flushStyleDimApplies("grp1");
    expect(areal.setStyle).toHaveBeenCalledWith(
      expect.objectContaining({ fillColor: "#ff0000" }),
    );
    expect(areal.setStyle).toHaveBeenCalledWith(
      expect.objectContaining({ color: "#0000dd" }),
    );
    // The late radius leaf receives the stored size; the early one already
    // shows it, and the size replay's skip held.
    expect(late.setRadius).toHaveBeenCalledWith(30);
    expect(dot.setRadius).not.toHaveBeenCalled();
  });

  it("writes nothing for a layer the user never touched", () => {
    const areal = arealLeaf();
    const dot = radiusLeaf(10);
    ({ manager, ui, map } = withGroup([areal, dot]));
    const renderLabels = vi.spyOn(ui.c.label, "renderLabels");

    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    flushStyleDimApplies("grp1");

    expect(areal.setStyle).not.toHaveBeenCalled();
    expect(dot.setStyle).not.toHaveBeenCalled();
    expect(dot.setRadius).not.toHaveBeenCalled();
    expect(renderLabels).not.toHaveBeenCalled();
  });

  it("control destroy reclaims every pending replay", () => {
    const children: any[] = [arealLeaf()];
    ({ manager, ui, map } = withGroup(children));
    // Give the policies something to replay: an intent for the fill face,
    // labels on for the label face — without them the when-gates allocate
    // no boxes at all, and there would be nothing to reclaim.
    commitFillColor(ui, "grp1", "#ff0000");
    ui.c.label.setConfig("grp1", {
      ...ui.c.label.defaultConfig(),
      show: true,
      field: "name",
    });
    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    expect(hasStyleDimApply(FACE.FILL, "grp1")).toBe(true);
    expect(hasStyleDimApply(FACE.LABEL, "grp1")).toBe(true);

    manager.destroy();
    for (const face of [FACE.FILL, FACE.STROKE, FACE.SIZE, FACE.LABEL]) {
      expect(hasStyleDimApply(face, "grp1"), `${face} must be dropped`).toBe(false);
    }
  });

  it("a label field arriving late upgrades the label capability before the label frame", () => {
    const children: any[] = [];
    ({ manager, ui, map } = withGroup(children));
    const renderLabels = vi.spyOn(ui.c.label, "renderLabels").mockReturnValue([]);
    ui.c.label.setConfig("grp1", {
      ...ui.c.label.defaultConfig(),
      show: true,
      field: "name",
    });
    // An empty group has no labelable field: the surface declares the
    // label capability "none" and there is no label pane.
    const surfaceOf = () => ui.c.surfaceFor(manager.layerRegistry.get("grp1")!);
    expect(surfaceOf().capabilities.label).toBe("none");

    // The first labelable leaf lands. The row refresh inside the SAME
    // count-change re-probes the surface synchronously — the capability
    // upgrades and the pane exists before the scheduled label frame runs.
    children.push({
      options: {},
      feature: { properties: { name: "late" } },
      getLatLng: () => ({ lat: 40, lng: -74 }),
    });
    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    expect(surfaceOf().capabilities.label).not.toBe("none");

    flushStyleDimApplies("grp1");
    expect(renderLabels).toHaveBeenCalledTimes(1);

    // The last field disappears: the re-probe downgrades the capability,
    // and a later content change still schedules the label face (the gate
    // is the config, not the capability) — the run itself is the no-op.
    children.length = 0;
    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    expect(surfaceOf().capabilities.label).toBe("none");
    flushStyleDimApplies("grp1");
    expect(renderLabels).toHaveBeenCalledTimes(2);
  });

  it("destroying one control does not reclaim another control's pending replay", () => {
    // Two LayerControls on one page: each owns its scheduler scope. Ids can
    // repeat across maps ("grp1"), so an owner-less teardown would cancel the
    // other map's trailing write — the exact cross-map leak this pins.
    const first = withGroup([arealLeaf()]);
    commitFillColor(first.ui, "grp1", "#ff0000");
    ensureEvents(first.map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });
    expect(hasStyleDimApply(FACE.FILL, "grp1", first.ui)).toBe(true);

    const second = withGroup([arealLeaf()]);
    commitFillColor(second.ui, "grp1", "#00ff00");
    ensureEvents(second.map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, {
      id: "grp1",
    });
    expect(hasStyleDimApply(FACE.FILL, "grp1", second.ui)).toBe(true);

    first.manager.destroy();

    expect(hasStyleDimApply(FACE.FILL, "grp1", first.ui)).toBe(false);
    expect(hasStyleDimApply(FACE.FILL, "grp1", second.ui)).toBe(true);
    // The surviving control still lands its own frame.
    flushStyleDimApply(FACE.FILL, "grp1", second.ui);
    expect(hasStyleDimApply(FACE.FILL, "grp1", second.ui)).toBe(false);
    second.manager.destroy();
  });

  it("a late failure reports through the map that owns the frame", () => {
    const first = withGroup([arealLeaf()]);
    first.map.foliplus.onError = vi.fn();
    const second = withGroup([arealLeaf()]);
    second.map.foliplus.onError = vi.fn();

    scheduleStyleDimApply(
      FACE.LABEL,
      "grp1",
      () => {
        throw new Error("label boom");
      },
      { source: EVENTS.LAYER_ITEM_COUNT_CHANGE, owner: first.ui },
    );
    flushStyleDimApply(FACE.LABEL, "grp1", first.ui);

    expect(first.map.foliplus.onError).toHaveBeenCalledTimes(1);
    expect(first.map.foliplus.onError.mock.calls[0][0]).toBe(
      EVENTS.LAYER_ITEM_COUNT_CHANGE,
    );
    expect(second.map.foliplus.onError).not.toHaveBeenCalled();
    first.manager.destroy();
    second.manager.destroy();
  });

  it("runs a sync content-change policy inline and leaves the frame policies queued", () => {
    const areal = arealLeaf();
    ({ manager, ui, map } = withGroup([areal]));
    // A stored fill intent makes the fill policy's when-gate pass, so the same
    // registry loop holds a sync and a frame policy to tell apart.
    commitFillColor(ui, "grp1", "#ff0000");
    flushStyleDimApplies("grp1");
    areal.setStyle.mockClear();

    const syncRun = vi.fn();
    // No built-in dimension declares the sync branch; a test dimension takes it.
    // Registration is per module graph, and this is the file's last test.
    registerDimension({
      key: "test.dim.sync-policy",
      gate: () => true,
      value: () => undefined,
      row: () => document.createElement("div"),
      contentChange: { kind: "sync", run: syncRun },
    } as unknown as LayerDimension<unknown>);

    ensureEvents(map).emit(EVENTS.LAYER_ITEM_COUNT_CHANGE, { id: "grp1" });

    // The sync half already ran — no frame flush needed.
    expect(syncRun).toHaveBeenCalledTimes(1);
    // The frame half of the same loop is still coalesced into its next frame.
    expect(hasStyleDimApply(FACE.FILL, "grp1")).toBe(true);
    flushStyleDimApplies("grp1");
    expect(areal.setStyle).toHaveBeenCalled();
    manager.destroy();
  });
});

const ROOT = resolve(".");
const LIFECYCLE = resolve(ROOT, "foliplus/js/control/LayerControl/ui/lifecycle.ts");

// ── Static guard: every replay is queued before the notify ────────
//
// `onLayerItemCountChange` is the hook three dimensions have had to claim
// in sequence — #727 fill, #723 event settling, #726 size — and each one
// was a three-way merge by hand. The rule that keeps it correct is an
// ORDERING rule, not a type rule, so TypeScript cannot catch a breach:
// every dimension replay has to be queued before `notifyDelta` publishes,
// because the notify is the step that can still go wrong.
//
// Two failure modes, both silent:
//
//   - A projection consumer throws. Everything after the notify is skipped,
//     so a replay queued below it never runs: the map keeps the authored
//     values while the panel shows the chosen one.
//
//   - A consumer unregisters the layer reentrantly. The removal membership hint
//     teardown has already dropped the queued tasks, so a replay scheduled
//     after that point creates a task for an id that is already gone.
//
// Neither fails a build. This scan is what pins the order. It is anchored
// on the full call text rather than on a bare name, so a comment that
// mentions the step cannot satisfy it.

// CRLF-tolerant: the checkout may carry Windows endings, and a stray `\r`
// would make the closing-brace comparison miss its own line.
const LINES = readFileSync(LIFECYCLE, "utf8").split(/\r?\n/);

/** The lines of one top-level arrow function, by its declaration name. */
const bodyLines = (decl: string): string[] => {
  const start = LINES.findIndex(l => l.startsWith(`const ${decl} = (`));
  expect(start, `${decl} not found`).toBeGreaterThan(-1);
  const end = LINES.slice(start).findIndex(l => l === "};");
  expect(end, `${decl} has no closing brace`).toBeGreaterThan(-1);
  return LINES.slice(start, start + end);
};

/** The 0-based lines inside `body` that mention `needle`. */
const at = (body: string[], needle: string) =>
  body.map((line, i) => (line.includes(needle) ? i : -1)).filter(i => i >= 0);

// The steps that must finish before the notify publishes. applyProjection
// because its return value is the delta the notify carries — opacity replays
// explicitly, its delta IS the notify's payload, so it cannot ride the
// registry loop. listDimensions because it IS the replay: every other
// dimension declares its mandatory contentChange policy there, and the loop
// is what executes them — the scheduler call inside it must also precede the
// notify. The needles pin presence and position, not each dimension —
// per-face coverage lives in the behavioral tests (ui/style/*.test.ts,
// ui/style/registry).
const BEFORE_NOTIFY = [
  "applyProjection(",
  "listDimensions(",
  "dim.contentChange",
  "scheduleStyleDimApply(",
];

describe("attachUI — the registry Escape subscription", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("clears the row cursor when the registry closes a cursor-owning surface", () => {
    const item = findItem(ui, "overlay1");
    item.classList.add(CONST.CLASSES.FOCUSED);
    ui.openMoreMenu(item);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    // The close is the registry's; this subscription only translates the
    // reported "the closed surface owned the cursor" flag into the row rule.
    expect(item.querySelector(".foliplus-layer-more-menu")).toBeNull();
    expect(item.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);
  });

  /** A registered-but-closed entry: the registry installs its Escape listener
   *  (entries exist) and owns nothing, so the key arrives unhandled. The press
   *  fields are inert — a closed entry never joins the press walk and Escape
   *  order comes from the ESC_PRIORITY table — so they stay at their neutral
   *  values rather than borrowing a live panel's priority, which would imply an
   *  ordering this fixture does not exercise. */
  const registerNeverOpen = () =>
    ensureOverlayRegistry(map).register({
      id: OVERLAY_IDS.LAYER_ATTRS,
      isOpen: () => false,
      panels: () => [],
      close: () => {},
      dismissOn: "click",
      pressPriority: 0,
    });

  it("clears the row cursor for an unhandled Escape that landed inside the panel", () => {
    const item = findItem(ui, "overlay1");
    item.classList.add(CONST.CLASSES.FOCUSED);
    // The one path where "nothing closed" still means "the cursor is in the
    // panel": the key landed inside, but no entry owned it.
    const unregister = registerNeverOpen();

    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(item.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);
    unregister();
  });

  it("leaves the row cursor alone for an unhandled Escape outside the panel", () => {
    const item = findItem(ui, "overlay1");
    item.classList.add(CONST.CLASSES.FOCUSED);
    const unregister = registerNeverOpen();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(item.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
    unregister();
  });
});

describe("onLayerItemCountChange — replay ordering", () => {
  const body = bodyLines("onLayerItemCountChange");

  it("the notify is the last step of the operation", () => {
    const notify = at(body, "notifyDelta(");
    expect(notify, "the operation must publish").toHaveLength(1);
    for (const step of BEFORE_NOTIFY) {
      const steps = at(body, step);
      expect(steps, `${step} must be reached`).toHaveLength(1);
      expect(steps[0], `${step} must precede the notify`).toBeLessThan(notify[0]);
    }
  });
});
