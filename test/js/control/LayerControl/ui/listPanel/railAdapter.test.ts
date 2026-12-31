// test/js/control/LayerControl/ui/listPanel/railAdapter — DOM contract for the rail reducer adapter.
import { asDouble } from "#test/fixture.js";
import { attachedPanel, initFixture } from "../fixture.js";
import {
  folderFixture,
  folderRowOf,
  folderViewDoc,
  makeUi,
  rowOf,
} from "./drag.fixture.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ROLE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { folderFoldKey } from "#control/LayerControl/fold/index.js";
import { rebuildList } from "#control/LayerControl/ui/listPanel/index.js";
import {
  bindRailAdapter,
  clearRailCursor,
  clearRailDrag,
  flushRailState,
  markRailRowsDirty,
  startRailDrag,
  syncRailDragClasses,
  syncRailState,
} from "#control/LayerControl/ui/listPanel/railAdapter.js";
import {
  RAIL_ATTRIBUTE,
  RAIL_DROP_STATE,
  RAIL_FOLD,
  RAIL_INTERACTION,
  RAIL_OCCUPANT,
  RAIL_PUSH,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import type { FilterPanelState } from "#control/LayerControl/ui/overlayPanel/filter.js";
import {
  closeSurface,
  openSurface,
} from "#control/LayerControl/ui/overlayPanel/openSurface.js";

const pointerEvent = (
  type: "pointerover" | "pointerout",
  target: HTMLElement,
  relatedTarget: EventTarget | null = null,
): PointerEvent => {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
  target.dispatchEvent(event);
  return event;
};

const railRows = (ui: Parameters<typeof attachedPanel>[0]) => {
  const panel = attachedPanel(ui);
  return {
    panel,
    role: panel.querySelector<HTMLElement>(`.${CONST.CLASSES.ROLE_ROW}`)!,
    folder: folderRowOf(ui, "f"),
    member: rowOf(ui, "f1"),
  };
};

describe("rail adapter patch coverage branches", () => {
  const twoRows = () =>
    initFixture({
      data: [
        {
          id: "a",
          name: "A",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "b",
          name: "B",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });

  it("ignores a pointer event with no row or a same-row move inside the row", () => {
    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    // no owning row: dispatch on the panel container itself
    pointerEvent("pointerover", attachedPanel(ui));
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    // same-row move within the same row (no panel on either side)
    pointerEvent("pointerover", row, row);
    pointerEvent("pointerout", row, row);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
  });

  it("translates the remaining drag zones and clears on an unkeyed target", () => {
    const { ui } = twoRows();
    const source = rowOf(ui, "a");
    const target = rowOf(ui, "b");
    startRailDrag(ui, source);
    // INTO zone
    target.classList.add(CONST.CLASSES.DRAG_OVER_INTO);
    ui.listPanel.lastDragOverItem = target;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(target.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.JOIN);
    // typed API with a row that has no order key -> DRAG_CLEAR
    const anonymous = document.createElement("div");
    // setRailDropTarget is internal; drive via syncRailDragClasses with a
    // lastDragOverItem that carries a drag class but no key attribute.
    anonymous.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
    ui.listPanel.lastDragOverItem = anonymous;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(target.hasAttribute(RAIL_ATTRIBUTE.DROP)).toBe(false);
    clearRailDrag(ui);
  });

  it("ignores focus-out with no row or a same-row focus move", () => {
    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    row.focus();
    // focusout dispatched with relatedTarget inside the same row is ignored
    const event = new FocusEvent("focusout", { bubbles: true });
    Object.defineProperty(event, "relatedTarget", {
      value: row.querySelector(".foliplus-layer-label") ?? row,
    });
    row.dispatchEvent(event);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.FOCUS);
  });
});

describe("rail adapter DOM contract", () => {
  it("projects View rows and writes the rest contract", () => {
    const { ui } = folderFixture(["f"]);
    const { role, folder, member } = railRows(ui);
    expect(role.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    expect(role.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.ABSENT);
    expect(role.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.ABSENT);
    expect(role.getAttribute(RAIL_ATTRIBUTE.FOLD)).toBe(RAIL_FOLD.EXPANDED);
    expect(role.getAttribute(RAIL_ATTRIBUTE.DRAGGABLE)).toBe("false");

    expect(folder.getAttribute(RAIL_ATTRIBUTE.DEPTH)).toBe("1");
    expect(folder.getAttribute(RAIL_ATTRIBUTE.FOLDABLE)).toBe("true");
    expect(member.getAttribute(RAIL_ATTRIBUTE.DEPTH)).toBe("2");
    expect(member.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.HIDDEN);
    expect(member.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.SHOWN);
    expect(member.getAttribute(RAIL_ATTRIBUTE.STEMS)).toBe("0");
  });

  it("reprojects attributes onto replacement rows after a rebuild", () => {
    const { ui } = folderFixture(["f"]);
    const before = railRows(ui);
    rebuildList(ui);
    const after = railRows(ui);
    expect(after.member).not.toBe(before.member);
    expect(after.member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.REST,
    );
    expect(after.member.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.HIDDEN);
    expect(after.member.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.SHOWN);
  });

  it("delegates pointer hover and restores the resting row", () => {
    const { ui } = folderFixture(["f"]);
    const { member } = railRows(ui);
    pointerEvent("pointerover", member);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.HOVER,
    );
    expect(member.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.SHOWN);
    expect(member.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.HIDDEN);

    pointerEvent("pointerout", member);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    expect(member.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.HIDDEN);
    expect(member.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.SHOWN);
  });

  it("keeps panel hover out of the row cursor recipe", () => {
    const { ui } = folderFixture(["f"]);
    const { member } = railRows(ui);
    const panel = document.createElement("div");
    panel.className = CONST.CLASSES.STYLE_PANEL;
    member.appendChild(panel);
    const label = member.querySelector<HTMLElement>(`.${CONST.CLASSES.LAYER_LABEL}`)!;
    pointerEvent("pointerover", label);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.HOVER,
    );
    pointerEvent("pointerover", panel, label);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    expect(member.getAttribute(RAIL_ATTRIBUTE.GRIP)).toBe(RAIL_OCCUPANT.HIDDEN);
    expect(member.getAttribute(RAIL_ATTRIBUTE.TREE)).toBe(RAIL_OCCUPANT.SHOWN);
  });

  it("tracks keyboard focus independently of the DOM focus-visible class", () => {
    const { ui } = folderFixture(["f"]);
    const { member } = railRows(ui);
    const matches = member.matches.bind(member);
    vi.spyOn(member, "matches").mockImplementation(selector =>
      selector === ":focus-visible" ? true : matches(selector),
    );
    member.focus();
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.FOCUS,
    );
    member.blur();
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
  });

  it("raises only the current surface owner", () => {
    const { ui } = folderFixture(["f"]);
    const { folder, member } = railRows(ui);
    const panel = document.createElement("div");
    openSurface(ui, {
      kind: "attrs",
      item: member,
      panel,
      layerId: "f1",
    });
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("true");
    expect(folder.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("false");
    closeSurface(ui);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("false");
  });

  it("derives ancestor-hidden rows from the existing fold store", () => {
    const { ui } = folderFixture(["f"]);
    const { folder } = railRows(ui);
    ui.listPanel.foldedFolders[folderFoldKey(ROLE.OVERLAY, "f")] = true;
    rebuildList(ui);
    const rebuilt = railRows(ui);
    expect(rebuilt.folder.getAttribute(RAIL_ATTRIBUTE.FOLD)).toBe(RAIL_FOLD.COLLAPSED);
    expect(rebuilt.member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.HIDDEN,
    );
    expect(rebuilt.member.getAttribute(RAIL_ATTRIBUTE.HIDDEN_BY)).toBe(
      folder.getAttribute(CONST.DATA.ORDER_KEY),
    );
  });

  it("drives source, insertion gap, push, and teardown attributes", () => {
    const { ui } = initFixture({
      seedLayout: folderViewDoc(["f"]),
      data: [
        {
          id: "a",
          name: "A",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "f1",
          name: "F1",
          role: "overlay",
          folder: "f",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "f2",
          name: "F2",
          role: "overlay",
          folder: "f",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const root = rowOf(ui, "a");
    const member = rowOf(ui, "f2");
    const sibling = rowOf(ui, "f1");
    const folder = folderRowOf(ui, "f");
    startRailDrag(ui, root);
    member.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
    ui.listPanel.lastDragOverItem = member;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(root.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.SOURCE);
    expect(member.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.BEFORE);
    expect(sibling.getAttribute(RAIL_ATTRIBUTE.PUSH)).toBe(RAIL_PUSH.BOTTOM);

    member.classList.remove(CONST.CLASSES.DRAG_OVER_TOP);
    folder.classList.add(CONST.CLASSES.DRAG_OVER_BLOCKED);
    ui.listPanel.lastDragOverItem = folder;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(folder.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.REFUSE);
    expect(folder.hasAttribute(RAIL_ATTRIBUTE.PUSH)).toBe(false);

    clearRailDrag(ui);
    flushRailState(ui);
    expect(root.hasAttribute(RAIL_ATTRIBUTE.DROP)).toBe(false);
    expect(folder.hasAttribute(RAIL_ATTRIBUTE.DROP)).toBe(false);
  });

  it("translates the existing drag classes into one reducer target", () => {
    const { ui } = initFixture({
      data: [
        {
          id: "a",
          name: "A",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "b",
          name: "B",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const source = rowOf(ui, "a");
    const target = rowOf(ui, "b");
    startRailDrag(ui, source);
    target.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
    ui.listPanel.lastDragOverItem = target;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(target.getAttribute(RAIL_ATTRIBUTE.DROP)).toBe(RAIL_DROP_STATE.BEFORE);
    clearRailDrag(ui);
  });

  it("writes only the changed row on hover", () => {
    const { ui } = folderFixture(["f"]);
    const { folder, role, member } = railRows(ui);
    const folderWrite = vi.spyOn(folder, "setAttribute");
    const roleWrite = vi.spyOn(role, "setAttribute");
    pointerEvent("pointerover", member);
    flushRailState(ui);
    expect(folderWrite).not.toHaveBeenCalled();
    expect(roleWrite).not.toHaveBeenCalled();
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.HOVER,
    );
  });

  it("keeps a hidden target out of the insertion-gap channel", () => {
    const { ui } = folderFixture(["f"]);
    const root = rowOf(ui, "f1");
    const folder = folderRowOf(ui, "f");
    ui.listPanel.foldedFolders[folderFoldKey(ROLE.OVERLAY, "f")] = true;
    rebuildList(ui);
    const hidden = railRows(ui).member;
    startRailDrag(ui, root);
    hidden.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
    ui.listPanel.lastDragOverItem = hidden;
    syncRailDragClasses(ui);
    flushRailState(ui);
    expect(hidden.hasAttribute(RAIL_ATTRIBUTE.DROP)).toBe(false);
    expect(hidden.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.HIDDEN,
    );
    expect(folder.hasAttribute(RAIL_ATTRIBUTE.PUSH)).toBe(false);
  });

  it("derives drag-folded rows from the reducer and clears without a full query", () => {
    const { ui } = folderFixture(["f"]);
    const folder = folderRowOf(ui, "f");
    const member = rowOf(ui, "f1");
    startRailDrag(ui, folder);
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.DRAG_FOLDED)).toBe("");
    const query = vi.spyOn(ui.uiContainer!, "querySelectorAll");
    clearRailDrag(ui);
    flushRailState(ui);
    expect(member.hasAttribute(RAIL_ATTRIBUTE.DRAG_FOLDED)).toBe(false);
    expect(query).not.toHaveBeenCalledWith(CONST.SEL.ROW);
    query.mockRestore();
  });

  it("caches row lookup across frames and invalidates it on a rebuild", () => {
    const { ui } = folderFixture(["f"]);
    const { member } = railRows(ui);
    const query = vi.spyOn(ui.uiContainer!, "querySelectorAll");
    pointerEvent("pointerover", member);
    flushRailState(ui);
    pointerEvent("pointerout", member);
    flushRailState(ui);
    expect(query).not.toHaveBeenCalledWith(CONST.SEL.ROW);
    rebuildList(ui);
    expect(query).toHaveBeenCalledWith(CONST.SEL.ROW);
    query.mockRestore();
  });

  it("holds hover and drag writes to the structural performance budget", () => {
    const { ui } = initFixture({
      data: [
        {
          id: "a",
          name: "A",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "f1",
          name: "F1",
          role: "overlay",
          folder: "f",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
      seedLayout: {
        version: 2,
        folders: [{ key: "f", name: "f" }],
        order: { overlay: ["f"] },
        members: {},
      },
    });
    const root = rowOf(ui, "a");
    const member = rowOf(ui, "f1");
    const folder = folderRowOf(ui, "f");
    const rows = [root, member, folder];
    const writes = rows.map(row => vi.spyOn(row, "setAttribute"));
    for (const spy of writes) spy.mockClear();
    pointerEvent("pointerover", member);
    flushRailState(ui);
    const dirtyOnHover = writes.filter(spy => spy.mock.calls.length > 0);
    expect(dirtyOnHover.length).toBeLessThanOrEqual(2);
    expect(Math.max(...writes.map(spy => spy.mock.calls.length))).toBeLessThanOrEqual(
      4,
    );
    writes.forEach(spy => spy.mockClear());
    startRailDrag(ui, root);
    member.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
    ui.listPanel.lastDragOverItem = member;
    syncRailDragClasses(ui);
    flushRailState(ui);
    const dirtyOnDrag = writes.filter(spy => spy.mock.calls.length > 0);
    expect(dirtyOnDrag.length).toBeLessThanOrEqual(4); // D=2 plus source and neighbor
    expect(Math.max(...writes.map(spy => spy.mock.calls.length))).toBeLessThanOrEqual(
      4,
    );
    writes.forEach(spy => spy.mockRestore());
  });

  it("keeps the rail listener count constant and never binds a row", () => {
    const calls: { target: EventTarget; type: string }[] = [];
    const original = EventTarget.prototype.addEventListener;
    const listen = vi
      .spyOn(EventTarget.prototype, "addEventListener")
      .mockImplementation(function (
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        calls.push({ target: this, type: String(type) });
        return original.call(this, type, listener, options);
      });
    try {
      folderFixture(["f"]);
      const railListeners = calls.filter(call =>
        ["pointerover", "pointerout"].includes(call.type),
      );
      expect(railListeners.filter(call => call.type === "pointerover")).toHaveLength(1);
      expect(railListeners.filter(call => call.type === "pointerout")).toHaveLength(1);
      expect(
        railListeners.some(
          call =>
            call.target instanceof Element && call.target.matches?.(CONST.SEL.ROW),
        ),
      ).toBe(false);
    } finally {
      listen.mockRestore();
    }
  });

  it("consumes reducer drop and panel-focus fields instead of re-deriving them", () => {
    const source = readFileSync(
      join(
        process.cwd(),
        "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts",
      ),
      "utf8",
    );
    expect(source).toContain("state.drop");
    expect(source).toContain("state.panelFocusOwner");
    expect(source).not.toMatch(/dropStateOf/);
  });

  it("writes the reducer panel-focus owner attribute without moving the cursor", () => {
    const { ui } = folderFixture(["f"]);
    const { member } = railRows(ui);
    const panel = document.createElement("div");
    panel.className = CONST.CLASSES.STYLE_PANEL;
    member.appendChild(panel);
    panel.dispatchEvent(new Event("focusin", { bubbles: true }));
    flushRailState(ui);
    expect(member.getAttribute(RAIL_ATTRIBUTE.PANEL_FOCUS)).toBe("true");
    expect(member.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    panel.dispatchEvent(new Event("focusout", { bubbles: true }));
    flushRailState(ui);
    expect(member.hasAttribute(RAIL_ATTRIBUTE.PANEL_FOCUS)).toBe(false);
  });

  it("coalesces repeated View syncs into one animation frame", () => {
    const { ui } = folderFixture(["f"]);
    const raf = vi.spyOn(window, "requestAnimationFrame");
    for (let index = 0; index < 50; index += 1) syncRailState(ui);
    expect(raf).toHaveBeenCalledTimes(1);
    flushRailState(ui);
    raf.mockRestore();
  });
});

describe("rail adapter remaining branch coverage", () => {
  const twoRows = () =>
    initFixture({
      data: [
        {
          id: "a",
          name: "A",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
        {
          id: "b",
          name: "B",
          role: "overlay",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });

  it("binds and paints safely when the panel was already detached", () => {
    const { ui } = twoRows();
    const container = ui.uiContainer!;
    Object.defineProperty(ui, "uiContainer", { value: null, configurable: true });
    const unbind = bindRailAdapter(ui);
    markRailRowsDirty(ui);
    flushRailState(ui);
    // A second unbind reaches the dispose guard with no adapter left; the calls
    // must not throw (the test body would fail) and must leave the surface usable.
    unbind();
    unbind();
    // Re-attaching and rebinding proves the guard disposed cleanly: a fresh
    // adapter paints the resting cursor state instead of failing on a
    // half-disposed one.
    Object.defineProperty(ui, "uiContainer", { value: container, configurable: true });
    const row = rowOf(ui, "a");
    const rebind = bindRailAdapter(ui);
    markRailRowsDirty(ui);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    rebind();
  });

  it("falls back to zero folder-header entries for a role with no View entries", () => {
    const { ui } = twoRows();
    const orderView = vi
      .spyOn(ui.c, "orderView")
      .mockReturnValue({ entries: {} } as ReturnType<typeof ui.c.orderView>);
    Object.defineProperty(ui.c, "folderView", {
      value: undefined,
      configurable: true,
    });
    expect(() => syncRailState(ui)).not.toThrow();
    flushRailState(ui);
    expect(orderView).toHaveBeenCalled();
    // The other leg: a role with no layers but a non-empty order list in the
    // folder mirror still gets a header (the nullish fallback is not taken).
    Object.defineProperty(ui.c, "folderView", {
      value: { folders: [], order: { base: ["f"] }, members: {} },
      configurable: true,
    });
    expect(() => syncRailState(ui)).not.toThrow();
    flushRailState(ui);
    expect(orderView).toHaveBeenCalledTimes(4);
    orderView.mockRestore();
  });

  it("treats a stub UI with no folder mirror as zero folder headers", () => {
    const ui = makeUi({ containers: ["a"] });
    ui.c.orderView = () => ({ entries: {} }) as ReturnType<typeof ui.c.orderView>;
    ui.listPanel.authorDefaultFoldedRoles = {};
    Object.assign(ui, { overlayPanel: { surface: null } });
    expect(ui.c.folderView).toBeUndefined();
    expect(() => syncRailState(ui)).not.toThrow();
    flushRailState(ui);
    expect(ui.uiContainer?.querySelector(`.${CONST.CLASSES.ROLE_ROW}`)).toBeNull();
  });

  it("derives the panel-focus owner from a filter surface", () => {
    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    const state = asDouble<FilterPanelState>({
      item: row,
      panel: document.createElement("div"),
      layerId: "a",
      view: { dimensions: [] },
      writing: false,
    });
    openSurface(ui, { kind: "filter", state });
    syncRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("true");
    closeSurface(ui);
  });

  it("keeps an already-open owner open on a repeated View sync", () => {
    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    const panel = document.createElement("div");
    openSurface(ui, { kind: "attrs", item: row, panel, layerId: "a" });
    syncRailState(ui);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("true");
    // The second sync sees the same owner in openPanelOwners: no close/open
    // churn, and the raised owner is still the only one after the flush.
    syncRailState(ui);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("true");
    expect(rowOf(ui, "b").getAttribute(RAIL_ATTRIBUTE.RAISED)).toBe("false");
    closeSurface(ui);
  });

  it("clears the cursor without an adapter and from a legacy focus marker", () => {
    const bare = makeUi({ containers: ["a"] });
    clearRailCursor(bare);
    // No adapter is bound, so the clear is a no-op: it cannot leave a cursor
    // attribute behind on the bare surface.
    expect(
      bare.uiContainer?.querySelectorAll(`[${RAIL_ATTRIBUTE.INTERACTION}]`).length,
    ).toBe(0);

    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    pointerEvent("pointerover", row);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.HOVER);
    row.classList.add(CONST.CLASSES.FOCUSED);
    clearRailCursor(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    row.classList.remove(CONST.CLASSES.FOCUSED);
  });

  it("ignores a legacy focus marker with no order key", () => {
    const { ui } = twoRows();
    const container = attachedPanel(ui);
    const stray = document.createElement("div");
    stray.className = `${CONST.CLASSES.LAYER_ITEM} ${CONST.CLASSES.FOCUSED}`;
    container.appendChild(stray);
    expect(() => clearRailCursor(ui)).not.toThrow();
    expect(rowOf(ui, "a").getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.REST,
    );
    stray.remove();
  });

  it("ignores pointer and focus events on rows without an order key", () => {
    const { ui } = twoRows();
    const container = attachedPanel(ui);
    const stray = document.createElement("div");
    stray.className = CONST.CLASSES.LAYER_ITEM;
    const label = document.createElement("span");
    label.tabIndex = 0;
    stray.appendChild(label);
    container.appendChild(stray);
    expect(() => {
      pointerEvent("pointerover", stray);
      pointerEvent("pointerout", stray);
      const focusOut = new FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: container,
      });
      label.dispatchEvent(focusOut);
      flushRailState(ui);
    }).not.toThrow();
    expect(rowOf(ui, "a").getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(
      RAIL_INTERACTION.REST,
    );
    stray.remove();
  });

  it("treats a pointer-out from inside the floating panel as panel hover", () => {
    const { ui } = twoRows();
    const row = rowOf(ui, "a");
    const panel = document.createElement("div");
    panel.className = CONST.CLASSES.STYLE_PANEL;
    row.appendChild(panel);
    pointerEvent("pointerover", panel, row);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
    // Leaving the panel itself keeps the owner hover until the owning row is
    // left; without the panelOwnerKey channel the cursor would light up here.
    pointerEvent("pointerout", panel, document.body);
    flushRailState(ui);
    expect(row.getAttribute(RAIL_ATTRIBUTE.INTERACTION)).toBe(RAIL_INTERACTION.REST);
  });
});
