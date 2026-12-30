import {
  type EscapeHandled,
  type FakeEntry,
  child,
  escape,
  installRegistry,
  makeEntry,
  panel,
  portalReleases,
  registry,
  restoreRegistry,
} from "./overlayRegistry.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_IDS } from "#core/overlay/index.js";
import { registerPortalRoot } from "#platform/portalRoot.js";

beforeEach(installRegistry);
afterEach(restoreRegistry);

describe("OverlayRegistry", () => {
  describe("escape dispatch", () => {
    it("closes the topmost open surface when no surface contains the target", () => {
      // Escape is a layer-stack key: focus may sit on <body> (a menu opened by
      // a pointer, a programmatic panel), so containment alone cannot decide.
      const attrs = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [panel()],
      });
      registry.register(attrs.entry);
      const seen: EscapeHandled[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));
      const event = escape(document.body);

      expect(attrs.closeCalls).toEqual([true]);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        isHandled: true,
        entryId: OVERLAY_IDS.LAYER_ATTRS,
        target: document.body,
        origin: "capture",
      });
      expect(event.defaultPrevented).toBe(true);
    });

    it("closes the owning entry once with restoreFocus and cancels the event", () => {
      const own = panel();
      const inner = child(own);
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [own],
      });
      registry.register(fake.entry);
      const seen: { isHandled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(inner);

      expect(fake.closeCalls).toEqual([true]);
      expect(event.defaultPrevented).toBe(true);
      expect(seen).toEqual([
        {
          isHandled: true,
          entryId: OVERLAY_IDS.LAYER_MENU,
          target: inner,
          origin: "capture",
        },
      ]);
    });

    it("closes an open picker before the menu that opened it", () => {
      const menuPanel = panel("menu");
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [menuPanel],
        dismissOn: "click",
      });
      // The picker popup is portalled, so its entry owns no panel: Escape is
      // ordered by ESC_PRIORITY, not by which surface contains the focus.
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [],
        dismissOn: "click",
      });
      registry.register(menu.entry);
      registry.register(picker.entry);

      // Focus still on the menu (the action that opened the picker leaves it
      // there): the popup ranks above the menu, so it must close alone first.
      escape(child(menuPanel));
      expect(picker.closeCalls).toHaveLength(1);
      expect(menu.closeCalls).toHaveLength(0);

      escape(child(menuPanel));
      expect(menu.closeCalls).toHaveLength(1);
    });

    it("closes the highest-ranked open surface even when focus sits lower (style + picker)", () => {
      const stylePanel = panel("style");
      const pickerPortal = panel("picker-portal");
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [stylePanel],
      });
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [],
      });
      registry.register(style.entry);
      registry.register(picker.entry);
      // The picker's list belongs to the style panel's trigger here.
      portalReleases.push(registerPortalRoot(pickerPortal, child(stylePanel)));

      // Focus inside the style panel but the picker popup is the top layer:
      // Escape must close only the picker, never tear the drawer down too.
      escape(child(stylePanel));
      expect(picker.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
    });

    it("closes the higher-ranked entry when both contain the target (picker portal)", () => {
      const stylePanel = panel("style");
      // The picker's trigger lives inside the picker's own nested surface, so
      // both entries contain the portalled row and the ranking decides.
      const pickerPanel = child(stylePanel);
      const pickerPortal = panel("picker-portal");
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [stylePanel],
      });
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [pickerPanel],
      });
      registry.register(style.entry);
      registry.register(picker.entry);
      portalReleases.push(registerPortalRoot(pickerPortal, pickerPanel));

      escape(child(pickerPortal));
      expect(picker.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
    });

    it("closes the menu above a lower panel, one layer per Escape", () => {
      const menuPanel = panel("menu");
      const stylePanel = panel("style");
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        dismissOn: "click",
        panels: () => [menuPanel],
      });
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [stylePanel],
      });
      registry.register(menu.entry);
      registry.register(style.entry);

      escape(child(stylePanel));
      expect(menu.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
    });

    it("closes exactly one layer per Escape when only one is open", () => {
      const own = panel("only");
      const entry = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
      });
      registry.register(entry.entry);

      escape(child(own));
      expect(entry.closeCalls).toEqual([true]);

      // A second Escape has nothing left to close: it reports unhandled and
      // must not call close again.
      escape(child(own));
      expect(entry.closeCalls).toEqual([true]);
    });

    it("walks a three-layer stack by ESC_PRIORITY, one layer per press", () => {
      const attrsPanel = panel("attrs");
      const menuPanel = panel("menu");
      const attrs = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [attrsPanel],
      });
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [menuPanel],
        dismissOn: "click",
      });
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [],
        dismissOn: "click",
      });
      // Register in reverse priority order: the rank table, not insertion
      // order, decides the stack.
      registry.register(attrs.entry);
      registry.register(menu.entry);
      registry.register(picker.entry);

      // Focus stays in the lowest layer for every press.
      escape(child(attrsPanel));
      expect(picker.closeCalls).toEqual([true]);
      expect(menu.closeCalls).toEqual([]);
      expect(attrs.closeCalls).toEqual([]);

      escape(child(attrsPanel));
      expect(picker.closeCalls).toEqual([true]);
      expect(menu.closeCalls).toEqual([true]);
      expect(attrs.closeCalls).toEqual([]);

      escape(child(attrsPanel));
      expect(picker.closeCalls).toEqual([true]);
      expect(menu.closeCalls).toEqual([true]);
      expect(attrs.closeCalls).toEqual([true]);

      // Empty stack: no fourth close.
      escape(child(attrsPanel));
      expect(picker.closeCalls).toEqual([true]);
      expect(menu.closeCalls).toEqual([true]);
      expect(attrs.closeCalls).toEqual([true]);
    });

    it("does not handle Escape when the owner cannot close", () => {
      const own = panel();
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_FOCUS,
        panels: () => [own],
        closable: () => false,
      });
      registry.register(fake.entry);
      const seen: { isHandled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(child(own));

      expect(fake.closeCalls).toHaveLength(0);
      expect(fake.isOpen()).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(seen).toEqual([
        {
          isHandled: false,
          entryId: OVERLAY_IDS.LAYER_FOCUS,
          target: expect.anything(),
          origin: "capture",
        },
      ]);
    });

    it("ignores an Escape another handler already prevented", () => {
      const own = panel();
      const earlier = (event: KeyboardEvent): void => event.preventDefault();
      document.addEventListener("keydown", earlier, true);
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
      });
      registry.register(fake.entry);
      const seen: unknown[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      escape(child(own));

      document.removeEventListener("keydown", earlier, true);
      expect(fake.closeCalls).toHaveLength(0);
      expect(seen).toHaveLength(0);
    });

    it("passes Escape through to an editor and notifies the cursor owner exactly once", () => {
      const own = panel();
      const input = document.createElement("input");
      own.appendChild(input);
      const rename = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [own],
        isEscPassthroughOnEditable: true,
        clearsCursorOnClose: true,
      });
      const attrs = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [panel("attrs")],
        clearsCursorOnClose: true,
      });
      registry.register(rename.entry);
      registry.register(attrs.entry);
      const seen: { isHandled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(input);

      expect(rename.closeCalls).toHaveLength(0);
      expect(attrs.closeCalls).toHaveLength(0);
      expect(event.defaultPrevented).toBe(false);
      expect(seen).toEqual([
        {
          isHandled: true,
          entryId: OVERLAY_IDS.LAYER_RENAME,
          target: input,
          origin: "capture",
          clearsCursorOnClose: true,
        },
      ]);
    });

    it("drives the three cursor rules from the payload", () => {
      const container = panel("layer-control");
      const cursor = { cleared: 0 };
      // A real cursor owner keeps its own entries and hears the close through
      // the payload (the closed entry is no longer open, so a live lookup by
      // containment would miss it).
      const byId = new Map<string, FakeEntry>();
      registry.onEscapeHandled(payload => {
        if (payload.isHandled) {
          const closed = payload.entryId ? byId.get(payload.entryId) : undefined;
          if (closed?.entry.clearsCursorOnClose) cursor.cleared += 1;
          return;
        }
        if (payload.target && container.contains(payload.target)) cursor.cleared += 1;
      });

      // Rule 1: an isHandled close of a surface that owns the cursor clears it.
      const rowPanel = panel("attrs");
      rowPanel.dataset.owner = "cursor";
      const attrs = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [rowPanel],
        clearsCursorOnClose: true,
      });
      registry.register(attrs.entry);
      byId.set(OVERLAY_IDS.LAYER_ATTRS, attrs);
      escape(child(rowPanel));
      expect(cursor.cleared).toBe(1);

      // Rule 2: nothing owned the key, but the press was inside the container.
      const inside = child(container);
      escape(inside);
      expect(cursor.cleared).toBe(2);

      // Rule 3: nothing owned it and the press was elsewhere — untouched.
      escape(panel("elsewhere"));
      expect(cursor.cleared).toBe(2);
    });

    it("notifies subscribers in registration order and survives a throwing one", () => {
      registry.register(
        makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS, panels: () => [panel()] }).entry,
      );
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const order: string[] = [];
      registry.onEscapeHandled(() => {
        order.push("first");
        throw new Error("boom");
      });
      registry.onEscapeHandled(() => order.push("second"));

      escape(document.body);

      expect(order).toEqual(["first", "second"]);
      expect(error).toHaveBeenCalled();
    });

    it("ignores keys other than Escape", () => {
      const own = panel();
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
      });
      registry.register(fake.entry);
      const seen: unknown[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      child(own).dispatchEvent(event);

      expect(fake.closeCalls).toHaveLength(0);
      expect(seen).toHaveLength(0);
      expect(event.defaultPrevented).toBe(false);
    });

    it("treats a contentEditable host as an editor for the passthrough", () => {
      const own = panel();
      const editor = document.createElement("div");
      own.appendChild(editor);
      // The reflected attribute, not the isContentEditable property (which
      // jsdom does not implement): the same definition platform/inputOwnership
      // uses for key ownership.
      editor.setAttribute("contenteditable", "true");
      const passthrough = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [own],
        isEscPassthroughOnEditable: true,
      });
      registry.register(passthrough.entry);
      const seen: { isHandled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => {
        if (payload.entryId) {
          seen.push({ isHandled: payload.isHandled, entryId: payload.entryId });
        }
      });

      escape(editor);
      expect(passthrough.closeCalls).toHaveLength(0);
      expect(seen).toEqual([{ isHandled: true, entryId: OVERLAY_IDS.LAYER_RENAME }]);

      // A plain element is not an editor: the passthrough does not swallow a
      // close of the same surface.
      seen.length = 0;
      escape(child(own));
      expect(passthrough.closeCalls).toHaveLength(1);
      expect(seen).toEqual([{ isHandled: true, entryId: OVERLAY_IDS.LAYER_RENAME }]);
    });

    it("does not crash when Escape targets a node that is not an element", () => {
      const own = panel();
      const passthrough = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [own],
        isEscPassthroughOnEditable: true,
      });
      registry.register(passthrough.entry);

      // The registry listens on document capture, so a keydown dispatched on
      // the document itself has target nodeType 9 - a real Node, but with no
      // element and no parentElement.
      escape(document);

      // Not an editor surface: the top surface still closes.
      expect(passthrough.closeCalls).toHaveLength(1);
    });

    it("does not crash when the keydown target is not a node", () => {
      const own = panel();
      const passthrough = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [own],
        isEscPassthroughOnEditable: true,
      });
      registry.register(passthrough.entry);

      // Synthetic events from host code can carry a non-Node target (window,
      // a plain EventTarget). Shadow the readonly target so the dispatcher
      // sees exactly that shape.
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
      Object.defineProperty(event, "target", { value: new EventTarget() });
      document.dispatchEvent(event);

      expect(passthrough.closeCalls).toHaveLength(1);
    });

    it("stops notifying an unsubscribed callback", () => {
      const seen: unknown[] = [];
      const off = registry.onEscapeHandled(payload => seen.push(payload));
      off();
      escape(document.body);
      expect(seen).toHaveLength(0);
    });
  });
});
