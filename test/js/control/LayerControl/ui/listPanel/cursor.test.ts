import { attachWithGroup, attachedPanel, findItem, initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE } from "#core/layer/index.js";
import { ensureModes } from "#core/lifecycle/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import { folderFoldKey } from "#control/LayerControl/fold/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import {
  blurActiveItem,
  clearActiveItem,
  cursorRef,
  findVisibleNeighbor,
  getActiveLayerItem,
  getNavigableItems,
  moveActiveMarker,
  reconcileCursorAfterFold,
  reconcileCursorByIdentity,
  resolveActiveIdx,
  restoreCursor,
  setActiveItem,
  syncActiveItem,
  syncListCursor,
} from "#control/LayerControl/ui/listPanel/cursor.js";

describe("LayerUI cursor (pure cursor primitives)", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
    // Two overlay layers so the toggle-all row for overlay exists (single
    // child collapses to no toggle-all layout).
    if (!manager.layerRegistry.get("overlay2")) {
      manager.registerLayer({
        id: "overlay2",
        name: "Circles",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
    }
    ui.listPanel.foldedRoles = {};
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
    if (map) {
      const modes = ensureModes(map);
      if (modes.getMode("LayerControl") === "focusing") {
        modes.setMode("LayerControl", null);
      }
    }
  });

  const indexFor = (id: string) => ui.getNavigableItems().indexOf(findItem(ui, id));

  // ─────────────────── setActiveItem ───────────────────

  describe("setActiveItem", () => {
    it("adds the FOCUSED class to the target row", () => {
      const overlay = findItem(ui, "overlay1");
      const base = findItem(ui, "base1");

      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(0);

      setActiveItem(ui, indexFor("overlay1"));

      expect(overlay.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
      expect(base.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);
      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(1);
      expect(ui.listPanel.activeIdx).toBe(indexFor("overlay1"));
    });

    it("with an out-of-range index clears the cursor", () => {
      setActiveItem(ui, -1);
      expect(ui.listPanel.activeIdx).toBeNull();
      expect(attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`)).toBeNull();
    });
  });

  // ─────────────────── moveActiveMarker ───────────────────

  describe("moveActiveMarker", () => {
    it("removes FOCUSED from the previous row (mutual exclusivity)", () => {
      const overlay = findItem(ui, "overlay1");
      const base = findItem(ui, "base1");

      setActiveItem(ui, indexFor("overlay1"));
      expect(overlay.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
      expect(base.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);

      moveActiveMarker(ui, base, ui.getNavigableItems());

      expect(base.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
      expect(overlay.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);
      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(1);
      expect(ui.listPanel.activeIdx).toBe(indexFor("base1"));
    });

    it("clears the cursor when given no item", () => {
      setActiveItem(ui, 1);
      moveActiveMarker(ui, null, ui.getNavigableItems());
      expect(ui.listPanel.activeIdx).toBeNull();
    });

    it("normalizes an out-of-list item to a cleared cursor", () => {
      const detached = document.createElement("div");
      detached.className = CONST.CLASSES.LAYER_ITEM;
      moveActiveMarker(ui, detached, ui.getNavigableItems());
      expect(ui.listPanel.activeIdx).toBeNull();
      expect(attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`)).toBeNull();
    });
  });

  // ─────────────────── blurActiveItem / clearActiveItem ───────────────────

  describe("blurActiveItem", () => {
    it("removes the FOCUSED class but preserves the stored cursor", () => {
      const overlay = findItem(ui, "overlay1");
      setActiveItem(ui, indexFor("overlay1"));
      expect(overlay.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);

      blurActiveItem(ui);

      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(0);
      expect(ui.listPanel.activeIdx).toBe(indexFor("overlay1"));
    });
  });

  describe("clearActiveItem", () => {
    it("removes the FOCUSED class and resets activeIdx", () => {
      setActiveItem(ui, indexFor("overlay1"));
      expect(ui.listPanel.activeIdx).toBe(indexFor("overlay1"));

      clearActiveItem(ui);

      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(0);
      expect(ui.listPanel.activeIdx).toBeNull();
    });

    it("blurs a row focus that would otherwise resurrect the cursor", () => {
      const row = findItem(ui, "overlay1");
      setActiveItem(ui, indexFor("overlay1"));
      expect(document.activeElement).toBe(row);

      clearActiveItem(ui);

      // resolveActiveIdx() reads DOM focus; leaving it on the row would turn
      // the next sync into a re-activation of the cursor just cleared.
      expect(document.activeElement).not.toBe(row);
      expect(resolveActiveIdx(ui, ui.getNavigableItems())).toBeNull();
    });
  });

  // ─────────────────── getNavigableItems ───────────────────

  describe("getNavigableItems", () => {
    it("lists rows by class, so a checkbox-less row is reachable", () => {
      const colorRow = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      ) as HTMLElement | null;

      const items = getNavigableItems(ui);
      if (colorRow) expect(items).toContain(colorRow);
      const isRow = (el: HTMLElement) =>
        el.classList.contains(CONST.CLASSES.LAYER_ITEM) ||
        el.classList.contains(CONST.CLASSES.TOGGLE_ALL);
      expect(items.every(isRow)).toBe(true);
      expect(items.filter(isRow)).toHaveLength(items.length);

      const bareRow = document.createElement("div");
      bareRow.className = CONST.CLASSES.LAYER_ITEM;
      bareRow.setAttribute(CONST.DATA.LAYER_ID, "no-checkbox");
      attachedPanel(ui).appendChild(bareRow);

      expect(getNavigableItems(ui)).toContain(bareRow);
    });

    it("returns nothing once the panel is gone", () => {
      // The roving-cursor reads that follow a teardown must come back empty
      // rather than dereference the dead panel.
      const { ui: fresh } = initFixture({});
      fresh.c.uiContainer = null;
      expect(getNavigableItems(fresh)).toEqual([]);
    });
  });

  // ─────────────────── findVisibleNeighbor ───────────────────

  describe("findVisibleNeighbor", () => {
    it("returns -1 past the first and last navigable row", () => {
      const items = ui.getNavigableItems();
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(findVisibleNeighbor(ui, items, items.length - 1, 1)).toBe(-1);
      expect(findVisibleNeighbor(ui, items, 0, -1)).toBe(-1);
    });

    it("skips every layer row when both roles are folded", () => {
      ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true, [ROLE.BASE]: true };
      const items = ui.getNavigableItems();
      // Role headers stay navigable (they are the way back to the members);
      // every layer row is hidden by its role fold.
      const down = findVisibleNeighbor(ui, items, 0, 1);
      expect(items[down].classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
      expect(items[down].getAttribute(CONST.DATA.ROLE)).toBe(ROLE.BASE);
      expect(items[down].getAttribute(CONST.DATA.LAYER_ID)).toBeNull();
    });

    it("skips folded rows when stepping down from a folded role header", () => {
      // Fold facts (not painted classes) decide visibility: with the overlay
      // role folded, stepping down from its header must land on the next
      // navigable row that is not hidden — the base header.
      ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true };
      const items = ui.getNavigableItems();
      const overlayHeader = items.find(
        el =>
          el.classList.contains(CONST.CLASSES.TOGGLE_ALL) &&
          el.getAttribute(CONST.DATA.ROLE) === ROLE.OVERLAY,
      )!;
      const startIdx = items.indexOf(overlayHeader);
      const nextIdx = findVisibleNeighbor(ui, items, startIdx, 1);
      expect(nextIdx).toBeGreaterThan(startIdx);
      expect(items[nextIdx].classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
      expect(items[nextIdx].getAttribute(CONST.DATA.ROLE)).toBe(ROLE.BASE);
    });
  });

  // ─────────────────── getActiveLayerItem ───────────────────

  describe("getActiveLayerItem", () => {
    it("resolves the row at the cursor index", () => {
      setActiveItem(ui, 0);
      const item = getActiveLayerItem(ui);
      expect(item).toBe(ui.getNavigableItems()[0]);
    });

    it("returns null without a cursor", () => {
      expect(ui.listPanel.activeIdx).toBeNull();
      expect(getActiveLayerItem(ui)).toBeNull();
    });

    it("returns null for a stale out-of-range cursor", () => {
      ui.listPanel.activeIdx = 999;
      expect(getActiveLayerItem(ui)).toBeNull();
    });
  });

  // ─────────────────── cursorRef ───────────────────

  describe("cursorRef", () => {
    it("returns a layer-kind ref when the cursor is on a layer row", () => {
      setActiveItem(ui, indexFor("overlay1"));
      expect(cursorRef(ui)).toEqual({ kind: "layer", id: "overlay1" });
    });

    it("returns a group-kind ref when the cursor is on a toggle-all row", () => {
      const toggleRow = attachedPanel(ui).querySelector(
        `[data-role="${ROLE.OVERLAY}"]`,
      ) as HTMLElement;
      setActiveItem(ui, ui.getNavigableItems().indexOf(toggleRow));
      expect(cursorRef(ui)).toEqual({ kind: "role", role: ROLE.OVERLAY });
    });

    it("normalizes an out-of-range cursor to null", () => {
      ui.listPanel.activeIdx = 999;
      expect(cursorRef(ui)).toBeNull();
    });

    it("returns null when activeIdx is null", () => {
      expect(ui.listPanel.activeIdx).toBeNull();
      expect(cursorRef(ui)).toBeNull();
    });
  });

  // ─────────────────── restoreCursor ───────────────────

  describe("restoreCursor", () => {
    it("re-homes a folded group row onto its toggle-all row", () => {
      attachWithGroup(ui);
      // The fold store is the fact source; no GROUP_FOLDED class is painted.
      ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true };

      restoreCursor(ui, { kind: "layer", id: "overlay1" });

      const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
      expect(lit?.classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
      expect(ui.listPanel.activeIdx).toBe(
        ui.getNavigableItems().indexOf(lit as HTMLElement),
      );
    });

    it("never leaves the cursor on a row hidden by a folder fold", () => {
      // A member row hidden by its folder's fold is not navigable. The fold
      // store is authoritative here — no GROUP_FOLDED class is painted — and
      // the cursor falls back to the role header rather than the hidden row.
      const folderUi = initFixture({
        data: [{ id: "road1", name: "Road 1", role: ROLE.OVERLAY, folder: "Roads" }],
      }).ui;
      folderUi.listPanel.foldedFolders = {
        [folderFoldKey(ROLE.OVERLAY, "Roads")]: true,
      };

      restoreCursor(folderUi, { kind: "layer", id: "road1" });

      const lit = attachedPanel(folderUi).querySelector<HTMLElement>(
        `.${CONST.CLASSES.FOCUSED}`,
      );
      expect(lit).not.toBeNull();
      expect(lit!.getAttribute(CONST.DATA.LAYER_ID)).toBeNull();
      expect(lit!.classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
    });

    it("clears the cursor when the ref matches no row", () => {
      setActiveItem(ui, 0);
      restoreCursor(ui, { kind: "layer", id: "ghost-layer" });
      expect(ui.listPanel.activeIdx).toBeNull();
      expect(attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`)).toBeNull();
    });

    it("clears the cursor when ref is null", () => {
      setActiveItem(ui, 0);
      restoreCursor(ui, null);
      expect(ui.listPanel.activeIdx).toBeNull();
    });

    it("leaves a detached panel's cursor untouched", () => {
      // The teardown can reconcile after the root left the DOM; fighting it
      // by clearing the marker or the ledger would run a half teardown on a
      // panel that is already gone.
      const row = getNavigableItems(ui)[0];
      row.classList.add(CONST.CLASSES.FOCUSED);
      ui.listPanel.activeIdx = 0;
      ui.uiContainer!.remove();

      reconcileCursorAfterFold(ui, null);

      expect(row.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
      expect(ui.listPanel.activeIdx).toBe(0);
    });

    it("restores the cursor to the same layer row after a rebuild", () => {
      const ref = cursorRef(ui);
      setActiveItem(ui, indexFor("overlay1"));
      expect(cursorRef(ui)).toEqual({ kind: "layer", id: "overlay1" });
      // Simulate rebuild: cursor was saved from an earlier render.
      restoreCursor(ui, ref ?? { kind: "layer", id: "overlay1" });
      const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
      expect(lit?.getAttribute(CONST.DATA.LAYER_ID)).toBe("overlay1");
    });

    it("keys a layer ref by kind, never by bare string", () => {
      // The kind tag is the collision guard: a layer legitimately named
      // "overlay" must not resolve to the overlay group header, even though
      // the header sits ahead of every layer row in the panel.
      setActiveItem(ui, indexFor("overlay1"));
      const header = attachedPanel(ui).querySelector(
        `.${CONST.CLASSES.TOGGLE_ALL}[data-role="overlay"]`,
      ) as HTMLElement;
      expect(header).not.toBeNull();

      restoreCursor(ui, { kind: "layer", id: "overlay1" });
      expect(ui.listPanel.activeIdx).toBe(indexFor("overlay1"));
      expect(ui.getNavigableItems()[ui.listPanel.activeIdx ?? -1]).not.toBe(header);
    });

    it("reads a row with neither key as null", () => {
      // refOf's defensive tail: a navigable-classed element that carries
      // neither a layer id nor a group carries no identity at all. Stripping
      // the keys off the focused row drives cursorRef through that branch.
      const row = findItem(ui, "overlay1");
      setActiveItem(ui, indexFor("overlay1"));
      row.removeAttribute(CONST.DATA.LAYER_ID);
      row.removeAttribute("data-role");

      expect(cursorRef(ui)).toBeNull();
    });
  });

  // ─────────────────── reconcileCursorByIdentity ───────────────────

  describe("reconcileCursorByIdentity", () => {
    it("clears a stale activeIdx when the captured ref is null", () => {
      syncListCursor(ui);
      const items = ui.getNavigableItems();
      // A cursor that outlived its rows: the stored index is past the end,
      // so cursorRef() normalizes it to null. Re-homing must clear the
      // ledger instead of clamping that stale index onto the last row.
      ui.listPanel.activeIdx = items.length + 3;
      items[items.length - 1].classList.add(CONST.CLASSES.FOCUSED);
      items[items.length - 1].focus();

      reconcileCursorByIdentity(ui, null);

      expect(ui.listPanel.activeIdx).toBeNull();
      // The focused row must not keep DOM focus either: resolveActiveIdx()
      // would read it back on the next navigation and revive the cursor.
      expect(document.activeElement).not.toBe(items[items.length - 1]);
      expect(resolveActiveIdx(ui, ui.getNavigableItems())).toBeNull();
      expect(ui.listPanel.listCursor?.index).toBe(-1);
      // The roving tab stop falls back to the first row, not the clamped last.
      expect(items[0].tabIndex).toBe(0);
      expect(items.filter(el => el.tabIndex === 0)).toHaveLength(1);
      expect(items[items.length - 1].tabIndex).toBe(-1);
      expect(
        attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length,
      ).toBe(0);
    });
  });

  // ─────────────────── resolveActiveIdx ───────────────────

  describe("resolveActiveIdx", () => {
    it("returns the focused row's index and syncs activeIdx", () => {
      const base = findItem(ui, "base1");
      base.focus();
      const expectedIdx = ui.getNavigableItems().indexOf(base);
      const result = resolveActiveIdx(ui, ui.getNavigableItems());
      expect(result).toBe(expectedIdx);
      expect(ui.listPanel.activeIdx).toBe(expectedIdx);
    });

    it("falls back to the stored cursor when no row holds focus", () => {
      setActiveItem(ui, 1);
      (document.activeElement as HTMLElement | null)?.blur?.();
      expect(resolveActiveIdx(ui, ui.getNavigableItems())).toBe(1);
    });

    it("ignores a focused row that is not navigable", () => {
      const before = ui.listPanel.activeIdx;
      const detached = document.createElement("div");
      detached.className = CONST.CLASSES.LAYER_ITEM;
      document.body.appendChild(detached);
      detached.focus();
      expect(resolveActiveIdx(ui, ui.getNavigableItems())).toBe(before);
      document.body.removeChild(detached);
    });

    it("walks a detached row that is focused via DOM override", () => {
      const before = ui.listPanel.activeIdx;
      const detached = document.createElement("div");
      detached.className = CONST.CLASSES.LAYER_ITEM;
      const desc = Object.getOwnPropertyDescriptor(document, "activeElement");
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => detached,
      });
      expect(resolveActiveIdx(ui, ui.getNavigableItems())).toBe(before);
      if (desc?.configurable) {
        Object.defineProperty(document, "activeElement", desc);
      }
    });
  });

  // ─────────────────── syncListCursor ───────────────────

  describe("syncListCursor", () => {
    it("reuses an existing cursor instance", () => {
      syncListCursor(ui);
      const cursor = ui.listPanel.listCursor;
      expect(cursor).not.toBeNull();
      syncListCursor(ui);
      expect(ui.listPanel.listCursor).toBe(cursor);
    });

    it("no-ops when the panel is detached", () => {
      syncListCursor(ui);
      const cursor = ui.listPanel.listCursor;
      expect(cursor).not.toBeNull();
      // Detach the container; a late timer tick must not touch a detached root.
      attachedPanel(ui).remove();
      expect(() => syncListCursor(ui)).not.toThrow();
      expect(ui.listPanel.listCursor).toBe(cursor);
    });
  });

  // ─────────────────── syncActiveItem ───────────────────

  describe("syncActiveItem", () => {
    it("no-ops when no row holds focus and no cursor is stored", () => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      expect(() => syncActiveItem(ui)).not.toThrow();
      expect(ui.listPanel.activeIdx).toBeNull();
    });

    it("moves the marker to the focused row when one exists", () => {
      const base = findItem(ui, "base1");
      base.focus();
      const expectedIdx = ui.getNavigableItems().indexOf(base);
      syncActiveItem(ui);
      expect(ui.listPanel.activeIdx).toBe(expectedIdx);
      expect(base.classList.contains(CONST.CLASSES.FOCUSED)).toBe(true);
    });
  });
});

describe("folder refs (refOf / rowByRef / restoreCursor)", () => {
  let manager: LayerController;
  let ui: LayerUI;

  const layoutFromRoles = (sections: Record<string, string[]>) => {
    const keys = new Set<string>();
    for (const list of Object.values(sections)) for (const k of list) keys.add(k);
    return {
      version: 2,
      folders: [...keys].map(k => ({ key: k, name: k })),
      order: sections,
      members: {},
    };
  };

  const folderRowOf = (key: string): HTMLElement =>
    attachedPanel(ui).querySelector(
      `[${CONST.DATA.FOLDER_KEY}="${key}"]`,
    ) as HTMLElement;

  beforeEach(() => {
    ({ manager, ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    }));
    ui.listPanel.foldedRoles = {};
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("reads a folder row as a folder ref", () => {
    const row = folderRowOf("roads");
    setActiveItem(ui, ui.getNavigableItems().indexOf(row));
    expect(cursorRef(ui)).toEqual({ kind: "folder", role: "overlay", key: "roads" });
  });

  it("re-homes a folder ref onto its folder row", () => {
    const row = folderRowOf("roads");
    restoreCursor(ui, { kind: "folder", role: "overlay", key: "roads" });
    const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
    expect(lit).toBe(row);
    expect(ui.listPanel.activeIdx).toBe(ui.getNavigableItems().indexOf(row));
  });

  it("re-homes a role ref onto the role header", () => {
    const header = attachedPanel(ui).querySelector(
      `.${CONST.CLASSES.TOGGLE_ALL}[data-role="overlay"]`,
    ) as HTMLElement;
    restoreCursor(ui, { kind: "role", role: "overlay" });
    const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
    expect(lit).toBe(header);
    expect(ui.listPanel.activeIdx).toBe(ui.getNavigableItems().indexOf(header));
  });

  it("falls back to data-role when a folded row lacks data-layer-type", () => {
    const row = findItem(ui, "rd1");
    ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true };
    row.removeAttribute("data-layer-type");
    row.setAttribute("data-role", "overlay");
    restoreCursor(ui, { kind: "layer", id: "rd1" });
    const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
    expect(lit?.classList.contains(CONST.CLASSES.TOGGLE_ALL)).toBe(true);
  });
});

describe("reconcileCursorByIdentity edges", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = initFixture());
    if (!manager.layerRegistry.get("overlay2")) {
      manager.registerLayer({
        id: "overlay2",
        name: "Circles",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
    }
    ui.listPanel.foldedRoles = {};
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("bails at the container guard when the panel is detached", () => {
    attachedPanel(ui).remove();
    expect(() =>
      reconcileCursorByIdentity(ui, { kind: "layer", id: "overlay1" }),
    ).not.toThrow();
  });

  it("clears the cursor when the ref matches no navigable row", () => {
    setActiveItem(ui, 0);
    reconcileCursorByIdentity(ui, { kind: "layer", id: "ghost-layer" });
    expect(ui.listPanel.activeIdx).toBeNull();
  });

  it("moves the marker when the ref matches a navigable row", () => {
    setActiveItem(ui, 0);
    reconcileCursorByIdentity(ui, { kind: "layer", id: "overlay1" });
    const lit = attachedPanel(ui).querySelector(`.${CONST.CLASSES.FOCUSED}`);
    expect(lit?.getAttribute(CONST.DATA.LAYER_ID)).toBe("overlay1");
    expect(ui.listPanel.activeIdx).toBe(
      ui.getNavigableItems().indexOf(lit as HTMLElement),
    );
  });
});

describe("foldedAwayOf defensive reads", () => {
  let cleanups: Array<() => void> = [];
  afterEach(() => {
    cleanups.forEach(fn => fn());
    cleanups = [];
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const folderFixture = () => {
    const f = initFixture({
      data: [{ id: "road1", name: "Road 1", role: ROLE.OVERLAY, folder: "Roads" }],
    });
    cleanups.push(() => f.manager.debouncedEnforce?.cancel?.());
    const row = findItem(f.ui, "road1");
    const header = attachedPanel(f.ui).querySelector<HTMLElement>(
      `.${CONST.CLASSES.TOGGLE_ALL}[${CONST.DATA.ROLE}="${ROLE.OVERLAY}"]`,
    )!;
    return { ...f, row, header };
  };

  const litRow = (ui: LayerUI): HTMLElement | null =>
    attachedPanel(ui).querySelector<HTMLElement>(`.${CONST.CLASSES.FOCUSED}`);

  it("keeps a row with no role identity navigable even when the role is folded", () => {
    const { ui, row, header } = folderFixture();
    ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true };
    row.removeAttribute(CONST.DATA.LAYER_TYPE);
    row.removeAttribute(CONST.DATA.ROLE);

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(row);
    expect(litRow(ui)).not.toBe(header);
  });

  it("reads author-default role folds when the user opinion record is absent", () => {
    const { ui, header } = folderFixture();
    (ui.listPanel as any).foldedRoles = undefined;
    ui.listPanel.authorDefaultFoldedRoles = { [ROLE.OVERLAY]: true };

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(header);
  });

  it("reads the user role fold when the author-default record is absent", () => {
    const { ui, header } = folderFixture();
    ui.listPanel.foldedRoles = { [ROLE.OVERLAY]: true };
    (ui.listPanel as any).authorDefaultFoldedRoles = undefined;

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(header);
  });

  it("treats a role with no view entries as having no folder-folded rows", () => {
    const { ui, row } = folderFixture();
    ui.listPanel.foldedFolders = { [folderFoldKey(ROLE.OVERLAY, "Roads")]: true };
    vi.spyOn(ui.c, "orderView").mockReturnValue({
      ...ui.c.orderView(),
      entries: { overlay: [], base: [] },
    });

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(row);
  });

  it("reads user folder folds when the author default record is absent", () => {
    const { ui, header } = folderFixture();
    (ui.listPanel as any).authorFoldedFolders = undefined;
    ui.listPanel.foldedFolders = { [folderFoldKey(ROLE.OVERLAY, "Roads")]: true };

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(header);
  });

  it("reads author folder folds when the user opinion record is absent", () => {
    const { ui, header } = folderFixture();
    ui.listPanel.authorFoldedFolders = new Set([folderFoldKey(ROLE.OVERLAY, "Roads")]);
    (ui.listPanel as any).foldedFolders = undefined;

    restoreCursor(ui, { kind: "layer", id: "road1" });

    expect(litRow(ui)).toBe(header);
  });
});
