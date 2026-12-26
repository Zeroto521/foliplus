import { attachedPanel, findItem, initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { getIntent } from "#control/LayerControl/ui/intent.js";

describe("LayerUI rename", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
    // Fold tests need two overlay layers, so overlay1 isn't collapsed into the
    // single-child "no toggle-all" layout. Registered here (not in the tests)
    // because initFixture() flushes the 300ms initTypesAndVisibility timeout
    // AFTER any nested beforeEach, which would drop a layer added inside a test.
    if (!manager.layerRegistry.get("overlay2")) {
      manager.registerLayer({
        id: "overlay2",
        name: "Circles",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
    }
    ui.listPanel.foldedRoles = {};
    ui.intentStore.seedValues("visible", {});
    // Folded-group state is persisted to localStorage, so a fold from one test
    // would be re-read by the next test's LayerUI constructor and present as
    // already-folded.
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    // Drop the debounced enforceOrder before tearing down the DOM — a real
    // timer would otherwise fire after body.innerHTML = "" and hit a detached
    // container (PaneManager.ensurePane).
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
    // LayerControl holds "focusing" mode during an in-flight focus; clear it
    // on the FIXTURE map (not window.map) so a focus-holding test cannot leak.
    if (map) {
      const modes = ensureModes(map);
      if (modes.getMode("LayerControl") === "focusing") {
        modes.setMode("LayerControl", null);
      }
    }
  });

  // ─────────────────── focusLayer() ───────────────────

  describe("rename menu item / renameLayer()", () => {
    it("openMoreMenu includes a rename-layer menu item for an overlay layer", () => {
      const item = findItem(ui, "overlay1");

      ui.openMoreMenu(item);

      const li = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      ) as HTMLElement | null;
      expect(li).not.toBeNull();
      expect(li?.getAttribute("role")).toBe("menuitem");
      expect(li?.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("openMoreMenu includes a rename-layer item for a base layer too", () => {
      const item = findItem(ui, "base1");

      ui.openMoreMenu(item);

      const li = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      );
      expect(li).not.toBeNull();
    });

    it("rename-layer item is not disabled even when the layer is hidden", () => {
      const checkbox = findItem(ui, "overlay1").querySelector(
        'input[type="checkbox"]',
      ) as HTMLInputElement;
      if (checkbox) checkbox.checked = false;

      const item = findItem(ui, "overlay1");
      ui.openMoreMenu(item);

      const renameLi = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      ) as HTMLElement | null;
      expect(renameLi?.getAttribute("aria-disabled")).not.toBe("true");
      // (focus-layer item in the same menu IS disabled.)
      const focusLi = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.FOCUS_LAYER}"]`,
      );
      expect(focusLi?.getAttribute("aria-disabled")).toBe("true");
    });

    it("clicking rename-layer opens an inline input inside the label", () => {
      const item = findItem(ui, "overlay1");
      ui.openMoreMenu(item);

      const li = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      ) as HTMLElement;
      li.click();

      expect(ui.overlayPanel.activeMenu).toBeNull();
      expect(ui.overlayPanel.activeRenameId).toBe("overlay1");
      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input?.classList.contains(CONST.CLASSES.RENAME_INPUT)).toBe(true);
      expect(input?.value).toBe("Polygons");
    });

    it("Enter commits a new name and restores the label text", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");
      expect(item.classList.contains(CONST.CLASSES.RENAMING)).toBe(true);

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "New Name";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(label.textContent).toBe("New Name");
      expect(getIntent(ui, "overlay1", "name")).toBe("New Name");
      expect(item.classList.contains(CONST.CLASSES.RENAMING)).toBe(false);
    });

    it("blur commits the current value", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "Via Blur";
      input.dispatchEvent(new Event("blur"));

      expect(label.textContent).toBe("Via Blur");
      expect(getIntent(ui, "overlay1", "name")).toBe("Via Blur");
    });

    it("Escape cancels and restores the original label text", () => {
      // map.foliplus.hint.set may be bound to the real HintManager on init;
      // spy on it to observe calls.
      const showHint = vi.spyOn(map.foliplus!.hint, "set");
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "abandon";
      // Escape defers the teardown so the keydown can still bubble to the
      // panel handler that clears the row cursor. Enable fake timers before
      // dispatching so the deferred timer is under test control.
      vi.useFakeTimers();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      vi.runAllTimers();

      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(label.textContent).toBe("Polygons");
      expect(manager.layerRegistry.get("overlay1")!.name).toBe("Polygons");
      // Escape is an intentional abandon — no empty-name hint.
      expect(showHint).not.toHaveBeenCalled();
      showHint.mockRestore();
    });

    it("deleting the layer cancels its open rename without committing (LAYER_RETIRED)", () => {
      // A user-added layer registered after attach: rename opens an inline
      // input; deleteLayer retires it via retireEntry → LAYER_RETIRED. The
      // in-flight rename must be cancelled (not committed) so a rename for a
      // deleted layer is never written.
      manager.registerLayer({
        id: "L1",
        name: "Added",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
      const item = findItem(ui, "L1");
      ui.renameLayer("L1");
      expect(ui.overlayPanel.activeRenameId).toBe("L1");
      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;
      input.value = "Should Not Commit";

      expect(manager.deleteLayer("L1")).toBe(true);

      // Cancel path: the rename is torn down silently, no value written.
      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(manager.layerRegistry.get("L1")).toBeUndefined();
    });

    it("deleting another layer keeps this rename input open", () => {
      manager.registerLayer({
        id: "L1",
        name: "Added",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
      manager.registerLayer({
        id: "L2",
        name: "Other",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
      ui.renameLayer("L1");
      expect(ui.overlayPanel.activeRenameId).toBe("L1");

      expect(manager.deleteLayer("L2")).toBe(true);

      expect(ui.overlayPanel.activeRenameId).toBe("L1");
    });

    it("blur after the input is torn down does not re-commit", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      // Escape tears the input down (finishRename removes it → triggers blur).
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      // Simulate the blur that removing the focused element fires.
      input.dispatchEvent(new Event("blur"));

      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(label.textContent).toBe("Polygons");
      expect(manager.layerRegistry.get("overlay1")!.name).toBe("Polygons");
    });

    it("committing an empty name is a no-op (label reverts, registry unchanged)", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "   ";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(label.textContent).toBe("Polygons");
      expect(manager.layerRegistry.get("overlay1")!.name).toBe("Polygons");
    });

    it("committing whitespace-only trims and updates the label", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "  Trimmed  ";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(label.textContent).toBe("Trimmed");
      expect(getIntent(ui, "overlay1", "name")).toBe("Trimmed");
    });

    it("committing an unchanged name does not write to renamedNames", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "Polygons"; // unchanged
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(getIntent(ui, "overlay1", "name")).toBeUndefined();
    });

    it("committing a changed name records it in renamedNames", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "Changed";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(getIntent(ui, "overlay1", "name")).toBe("Changed");
      // The label's resident tooltip follows the text write: both are written
      // by updateItemLabel, so a hover cannot keep announcing the old name.
      expect(label.title).toBe("Changed");
    });

    it("committing a rename updates the checkbox aria-label, not its tooltip", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;
      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      // The tooltip is the Select/Deselect affordance; a rename must not
      // occupy that slot.
      const tooltip = checkbox.title;
      expect(tooltip).not.toBe("");
      expect(tooltip).not.toBe("Renamed");

      input.value = "Renamed";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(checkbox.getAttribute("aria-label")).toBe("Renamed");
      expect(checkbox.title).toBe(tooltip);
      expect(label.title).toBe("Renamed");
    });

    it("renaming the color basemap updates the color input's aria-label too", () => {
      // The color row now carries a real checkbox (visibility toggle through
      // the executor). Both the label cell and the checkbox must announce the
      // rename, otherwise assistive tech keeps reading the locale default.
      const item = findItem(ui, CONST.SOLID_BASEMAP_ID);
      const colorInput = item.querySelector(
        `input[type="checkbox"]`,
      ) as HTMLInputElement;
      // Capture the pre-rename value from the source of truth, not the DOM:
      // the aria-label and the label cell are both projections of
      // displayName(), so comparing them against each other would pass either
      // way — vacuously if neither propagated, and without ever observing a
      // rename at all.
      const before = ui.displayName(CONST.SOLID_BASEMAP_ID);

      expect(colorInput.getAttribute("aria-label")).toBe(before);

      ui.renameLayer(CONST.SOLID_BASEMAP_ID);
      const input = (item.querySelector("label") as HTMLLabelElement).querySelector(
        "input",
      ) as HTMLInputElement;
      input.value = "My Color";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(item.querySelector("label")!.textContent).toBe("My Color");
      // The basemap row renames through the same write point, so its label
      // title follows too.
      expect((item.querySelector("label") as HTMLLabelElement).title).toBe("My Color");
      expect(colorInput.getAttribute("aria-label")).toBe("My Color");
      // The row tooltip is the TYPE label, a different slot from the name —
      // a rename must not move into it.
      const tooltip = item.getAttribute("title");
      expect(tooltip).not.toBe("My Color");
      expect(tooltip).not.toBe("");
    });

    it("keeps the renamed label title through hover and a state re-projection", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");
      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      input.value = "Changed";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(label.title).toBe("Changed");

      // A pointer event no longer re-measures/clears it (the delegated
      // overflow handler is gone)…
      label.dispatchEvent(new Event("pointerover", { bubbles: true }));
      expect(label.title).toBe("Changed");

      // …and a later state projection rewrites the same name, not the old one.
      ui.applyIntentState();
      expect(label.title).toBe("Changed");
      // The row tooltip stays the count · type sentence: never the name.
      expect(item.title).not.toContain("Changed");
    });

    it("renameLayer(no-op) for an unknown layer id does nothing", () => {
      ui.renameLayer("no-such-layer");

      expect(ui.overlayPanel.activeRenameId).toBeNull();
    });

    it("a layer whose row is not in the DOM keeps the open surface", () => {
      // Rows are a render product: the test empties the container to synthesize
      // the detach window. In the product path a rebuild detaches and re-appends
      // in one synchronous task, and the row menu is the only rename caller (a
      // row always exists there), so this state is reachable through the public
      // LayerControl.ui.renameLayer API. The guard must abort BEFORE
      // closeOverlays - otherwise it would tear down the surface the user has
      // open and then open nothing.
      const item = findItem(ui, "overlay1");
      ui.openMoreMenu(item);
      expect(ui.overlayPanel.surface?.kind).toBe("menu");

      ui.uiContainer!.innerHTML = "";
      ui.renameLayer("overlay1");

      expect(ui.overlayPanel.surface?.kind).toBe("menu");
      expect(ui.overlayPanel.activeMenu).not.toBeNull();
      expect(ui.overlayPanel.activeRenameId).toBeNull();
    });

    it("finishRename bails when the layer was removed from the registry mid-rename", () => {
      // Simulates a race: the user starts renaming, the layer is deleted
      // (e.g. another tab deletes it), and the commit callback fires.
      // The guard prevents writing into a stale row — the teardown
      // (removeInlineEditInput / updateItemLabel) is skipped, which is
      // correct: the registry entry is gone, so there's nothing to restore.
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");
      expect(ui.overlayPanel.activeRenameId).toBe("overlay1");

      manager.layerRegistry.remove("overlay1");

      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;
      input.value = "Ghost";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      // finishRename cleared activeRenameId before the guard, so subsequent
      // rename calls are not blocked. No exception was thrown.
      expect(ui.overlayPanel.activeRenameId).toBeNull();
    });

    it("Enter on the rename-layer menu item calls renameLayer (not focusLayer)", () => {
      const item = findItem(ui, "overlay1");
      ui.openMoreMenu(item);

      const li = item.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      ) as HTMLElement;
      li.focus();
      expect(document.activeElement).toBe(li);

      const focusSpy = vi.fn();
      const renameSpy = vi.fn();
      ui.focusLayer = focusSpy;
      ui.renameLayer = renameSpy;

      // The button natively consumes Enter, so a manual keydown dispatch must
      // NOT re-run the action — that would be the second dispatch the native
      // button conversion eliminated. The native click is the one path.
      ui.handleKeyDown(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }) as unknown as KeyboardEvent,
      );
      expect(renameSpy).not.toHaveBeenCalled();
      expect(focusSpy).not.toHaveBeenCalled();

      // The browser fires a click from a button’s Enter/Space; that is the
      // single dispatch, and it runs the entry’s own action (never focus).
      li.click();
      expect(renameSpy).toHaveBeenCalledWith("overlay1");
      expect(focusSpy).not.toHaveBeenCalled();
      // The menu closes like it does for a click on the same entry: it floats
      // over the row whose label just became an input. Focus is not returned
      // to the row, so the fresh input keeps it.
      expect(item.querySelectorAll(".foliplus-layer-more-menu").length).toBe(0);
    });

    it("Enter in the rename input does not bubble to the container handler (no toggle)", () => {
      // Ensure checkbox is checked so toggleFocusedLayer would flip it off.
      const item = findItem(ui, "overlay1");
      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      expect(checkbox.checked).toBe(true);

      ui.renameLayer("overlay1");

      const input = item.querySelector(
        `label input.${CONST.CLASSES.RENAME_INPUT}`,
      ) as HTMLInputElement;
      input.value = "New Name";

      const toggleSpy = vi.fn();
      (ui as { toggleFocusedLayer: unknown }).toggleFocusedLayer = toggleSpy;

      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );

      expect(getIntent(ui, "overlay1", "name")).toBe("New Name");
      expect(toggleSpy).not.toHaveBeenCalled();
      expect(checkbox.checked).toBe(true);
    });

    // ─────────── color basemap (outside layerRegistry) ───────────

    it("color layer more menu shows a disabled focus-layer item", () => {
      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      )!;
      ui.openMoreMenu(colorItem as HTMLElement);

      const focusLi = colorItem.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.FOCUS_LAYER}"]`,
      ) as HTMLElement | null;
      const renameLi = colorItem.querySelector(
        `.foliplus-layer-more-menu button[data-action="${CONST.ACTION.RENAME_LAYER}"]`,
      );
      expect(focusLi).not.toBeNull();
      expect(focusLi?.getAttribute("aria-disabled")).toBe("true");
      expect(renameLi).not.toBeNull();
    });

    it("renameLayer(SOLID_BASEMAP_ID) opens an inline input seeded with the displayed name", () => {
      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      )!;
      // Capture the label the UI already shows (locale "Solid Color") BEFORE
      // renaming — createInlineEditInput clears the label's text node.
      const displayed = colorItem.querySelector("label")!.textContent;
      ui.renameLayer(CONST.SOLID_BASEMAP_ID);

      expect(ui.overlayPanel.activeRenameId).toBe(CONST.SOLID_BASEMAP_ID);
      const label = colorItem.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input?.classList.contains(CONST.CLASSES.RENAME_INPUT)).toBe(true);
      // Default is the locale label, NOT the color hex (regression guard).
      expect(input?.value).toBe(displayed);
      expect(input?.value).not.toBe(ui.currentColor);
    });

    it("committing a color-layer rename persists to renamedNames (not the registry)", () => {
      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      )!;
      ui.renameLayer(CONST.SOLID_BASEMAP_ID);

      const label = colorItem.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;
      input.value = "My Base";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(label.textContent).toBe("My Base");
      expect(getIntent(ui, CONST.SOLID_BASEMAP_ID, "name")).toBe("My Base");
      // The color basemap is now in the registry (for the executor) — rename
      // still persists to renamedNames, not the registry entry's name field.
      expect(manager.layerRegistry.get(CONST.SOLID_BASEMAP_ID)?.name).not.toBe(
        "My Base",
      );
    });

    it("applying a persisted rename restores the color-layer label text", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({
          version: 2,
          intent: { renamedNames: { [CONST.SOLID_BASEMAP_ID]: "Custom Color" } },
        }),
      );
      // A fresh map identity is a fresh mount, so the persisted record is read.
      window.map = { ...window.map };
      ui.loadPersistedState();
      ui.applyIntentState();

      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      )!;
      expect(colorItem.querySelector("label")!.textContent).toBe("Custom Color");
      // The color input's aria-label and tooltip belong to the row builder:
      // the tooltip is the palette type label, and the aria-label stays the
      // color_map_label so the swatch is still announced as the basemap.
      const checkbox = colorItem.querySelector(
        'input[type="checkbox"]',
      ) as HTMLInputElement;
      expect(checkbox.title).not.toBe("Custom Color");
    });

    it("keeps a renamed color basemap through a re-render (fold/reorder)", () => {
      ui.renameLayer(CONST.SOLID_BASEMAP_ID);
      const firstLabel = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"] label`,
      )!;
      // The rename input lives inside the label; the first bare `input` in the
      // item is the color swatch, so scope to the label.
      const firstInput = firstLabel.querySelector("input") as HTMLInputElement;
      firstInput.value = "My Base";
      firstInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(firstLabel.textContent).toBe("My Base");

      // Fold toggle / reorder rebuild the list via renderInitialList + initTypesAndVisibility.
      ui.renderInitialList();
      ui.initTypesAndVisibility();

      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      )!;
      expect(colorItem.querySelector("label")!.textContent).toBe("My Base");
      // The tooltip is the TYPE label, not the layer name — a rename must not
      // change it, and it survives a re-render.
      const tooltip = colorItem.getAttribute("title");
      expect(tooltip).not.toBe("My Base");
      expect(tooltip).not.toBeNull();
    });
  });

  // ─────────────────── rename persistence ───────────────────

  describe("rename persistence (loadPersistedState / saveNamesState / applyIntentState)", () => {
    beforeEach(() => {
      window.localStorage.clear();
    });

    it("loadPersistedState reads renamed names from localStorage", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({
          version: 2,
          intent: { renamedNames: { overlay1: "Over1", base1: "Over2" } },
        }),
      );
      window.map = { ...window.map };

      ui.loadPersistedState();

      expect(ui.intentStore.dumpIntents()).toEqual({
        overlay1: { name: "Over1" },
        base1: { name: "Over2" },
      });
    });

    it("applyIntentState overwrites the registry name and the label text", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({
          version: 2,
          intent: { renamedNames: { overlay1: "Persisted Name" } },
        }),
      );
      window.map = { ...window.map };

      ui.loadPersistedState();
      ui.applyIntentState();

      const item = findItem(ui, "overlay1");
      expect(getIntent(ui, "overlay1", "name")).toBe("Persisted Name");
      // The sweep pushes the rename into the registry projection as well.
      expect(manager.layerRegistry.get("overlay1")?.name).toBe("Persisted Name");
      expect(item.querySelector("label")!.textContent).toBe("Persisted Name");
      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      expect(checkbox.getAttribute("aria-label")).toBe("Persisted Name");
      // The tooltip stays the Select/Deselect affordance, not the layer name.
      expect(checkbox.title).not.toBe("Persisted Name");
    });

    it("does not re-write a row that already holds the stored name", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({
          version: 2,
          intent: { renamedNames: { overlay1: "Persisted Name" } },
        }),
      );
      window.map = { ...window.map };
      ui.loadPersistedState();
      ui.applyIntentState();

      const item = findItem(ui, "overlay1");
      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      const setAttr = HTMLInputElement.prototype.setAttribute;
      let attrWrites = 0;
      vi.spyOn(checkbox, "setAttribute").mockImplementation(function (
        this: HTMLInputElement,
        ...args
      ) {
        attrWrites++;
        return setAttr.call(this, ...args);
      });

      try {
        ui.applyIntentState();

        // Everything already matches, so nothing is re-written.
        expect(attrWrites).toBe(0);
        expect(manager.layerRegistry.get("overlay1")!.name).toBe("Persisted Name");
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("a targeted apply updates only that layer's registry entry", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({
          renamedNames: { overlay1: "Renamed", base1: "Also Renamed" },
        }),
      );
      ui.loadPersistedState();

      manager.layerRegistry.get("overlay1")!.name = "Renamed";
      ui.applyIntentState("overlay1");

      expect(manager.layerRegistry.get("overlay1")!.name).toBe("Renamed");
      // The other layer was left alone — the targeted call must not sweep the
      // whole panel on every late registration.
      expect(manager.layerRegistry.get("base1")!.name).not.toBe("Also Renamed");
    });

    it("a targeted apply for an un-renamed id leaves the registry untouched", () => {
      // insertLateRow calls applyIntentState(id) for every late registration,
      // including layers the user never renamed. A missing rename must be a
      // no-op, not a write of undefined over the registry's own name.
      ui.intentStore.seedValues("name", {});

      const before = manager.layerRegistry.get("base1")!.name;
      const label = findItem(ui, "base1")!.querySelector("label")!;
      const labelBefore = label.textContent;

      ui.applyIntentState("base1");

      expect(manager.layerRegistry.get("base1")!.name).toBe(before);
      expect(label.textContent).toBe(labelBefore);
    });

    it("tolerates corrupt / non-object / empty names storage", () => {
      // Reset the fixture label/registry to the pristine name — sibling tests
      // may have renamed this layer before this case runs.
      const label = findItem(ui, "overlay1").querySelector(
        "label",
      )! as HTMLLabelElement;
      const layerInfo = manager.layerRegistry.get("overlay1")!;
      const checkbox = findItem(ui, "overlay1").querySelector(
        'input[type="checkbox"]',
      ) as HTMLInputElement;
      layerInfo.name = "Polygons";
      label.textContent = "Polygons";
      checkbox.setAttribute("aria-label", "Polygons");
      checkbox.title = "Polygons";
      ui.intentStore.seedValues("name", {});

      window.localStorage.setItem(CONST.STORAGE.KEY, "not-json");
      ui.loadPersistedState();
      expect(ui.intentStore.dumpIntents()).toEqual({});

      window.localStorage.setItem(CONST.STORAGE.KEY, "[]");
      ui.loadPersistedState();
      expect(ui.intentStore.dumpIntents()).toEqual({});

      window.localStorage.setItem(CONST.STORAGE.KEY, "null");
      ui.loadPersistedState();
      expect(ui.intentStore.dumpIntents()).toEqual({});

      // The label must stay at the pristine name — no crash, no empty text.
      expect(label.textContent).toBe("Polygons");
      expect(layerInfo.name).toBe("Polygons");
    });

    it("saveNamesState persists a committed rename into localStorage", () => {
      const label = findItem(ui, "overlay1").querySelector("label") as HTMLLabelElement;
      ui.renameLayer("overlay1");
      const input = label.querySelector("input") as HTMLInputElement;

      vi.useFakeTimers();
      input.value = "Persisted";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      vi.useRealTimers();

      const stored = JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!).intent;
      expect(stored.renamedNames).toEqual({ overlay1: "Persisted" });
    });

    it("debounces rapid renames into a single localStorage write", () => {
      const originalStorage = window.localStorage;
      const setItem = vi.fn();
      Object.defineProperty(window, "localStorage", {
        value: {
          getItem: () => null,
          setItem,
          removeItem: vi.fn(),
          clear: () => setItem.mockReset(),
        },
        writable: true,
        configurable: true,
      });

      vi.useFakeTimers();
      const label = findItem(ui, "overlay1").querySelector("label") as HTMLLabelElement;

      ui.renameLayer("overlay1");
      let input = label.querySelector("input") as HTMLInputElement;
      input.value = "First";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      ui.renameLayer("overlay1");
      input = label.querySelector("input") as HTMLInputElement;
      input.value = "Second";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      ui.renameLayer("overlay1");
      input = label.querySelector("input") as HTMLInputElement;
      input.value = "Third";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      expect(setItem).not.toHaveBeenCalled();
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      const namesCall = setItem.mock.calls.find((c: any) => {
        try {
          return "overlay1" in (JSON.parse(c[1]).intent.renamedNames ?? {});
        } catch {
          return false;
        }
      });
      expect(namesCall).toBeDefined();
      expect(JSON.parse(namesCall![1]).intent.renamedNames).toEqual({
        overlay1: "Third",
      });

      vi.useRealTimers();
      Object.defineProperty(window, "localStorage", {
        value: originalStorage,
        writable: true,
        configurable: true,
      });
    });

    it("does NOT write to localStorage when the committed name is unchanged", () => {
      const originalStorage = window.localStorage;
      const setItem = vi.fn();
      Object.defineProperty(window, "localStorage", {
        value: {
          getItem: () => null,
          setItem,
          removeItem: vi.fn(),
          clear: () => setItem.mockReset(),
        },
        writable: true,
        configurable: true,
      });

      vi.useFakeTimers();
      const label = findItem(ui, "overlay1").querySelector("label") as HTMLLabelElement;

      ui.renameLayer("overlay1");
      const input = label.querySelector("input") as HTMLInputElement;
      input.value = "Polygons"; // unchanged
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      const namesCall = setItem.mock.calls.find((c: any) => {
        try {
          return "overlay1" in (JSON.parse(c[1]).renamedNames ?? {});
        } catch {
          return false;
        }
      });
      expect(namesCall).toBeUndefined();

      vi.useRealTimers();
      Object.defineProperty(window, "localStorage", {
        value: originalStorage,
        writable: true,
        configurable: true,
      });
    });
  });

  describe("the deferred Escape teardown", () => {
    it("does not outlive the panel's timer owner", () => {
      const item = findItem(ui, "overlay1");
      ui.renameLayer("overlay1");
      const label = item.querySelector("label") as HTMLLabelElement;
      const input = label.querySelector("input") as HTMLInputElement;

      vi.useFakeTimers();
      // Escape parks the teardown on a 0ms timer so the keydown can finish
      // bubbling. That timer belongs to the panel, so the panel's teardown must
      // release it instead of relying on finishRename's own isActive guard.
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(ui.timers.names()).toContain("rename-deferred-teardown");

      ui.unbindEvents();

      expect(ui.timers.disposed).toBe(true);
      expect(ui.timers.names()).toEqual([]);
      vi.runAllTimers();
      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(label.textContent).toBe("Polygons");
    });
  });

  // ─────────────────── keyboard on more button ───────────────────
});
