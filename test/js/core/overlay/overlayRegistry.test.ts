import { asDouble } from "#test/fixture.js";
import { makeUnloadMap } from "../fixture.js";
import {
  addSpy,
  child,
  installRegistry,
  installed,
  makeEntry,
  panel,
  portalReleases,
  press,
  registry,
  removeSpy,
  removed,
  restoreRegistry,
} from "./overlayRegistry.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_IDS, ensureOverlayRegistry } from "#core/overlay/index.js";
import { registerPortalRoot } from "#platform/portalRoot.js";

beforeEach(installRegistry);
afterEach(restoreRegistry);

describe("OverlayRegistry", () => {
  // ───────────────────────────── registration ─────────────────────────────

  describe("registration", () => {
    it("rejects a duplicate id with a warning and a no-op unregister", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const first = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const second = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });

      registry.register(first.entry);
      const unregisterSecond = registry.register(second.entry);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        "duplicate overlay id: layer.attrs",
      );
      expect(registry.topmost()).toBe(first.entry);

      unregisterSecond();
      expect(registry.topmost()).toBe(first.entry);
    });

    it("accepts the same id again after unregister, with one live listener per type", () => {
      const first = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const unregister = registry.register(first.entry);
      unregister();

      const second = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      registry.register(second.entry);

      // Two installations, one removal: the listener count follows the live
      // entries, not the registration calls.
      expect(installed("mousedown")).toBe(2);
      expect(removed("mousedown")).toBe(1);

      const outside = panel();
      press(outside, "mousedown");
      expect(second.closeCalls).toHaveLength(1);
    });

    it("a stale unregister cannot remove a newer entry with the same id", () => {
      const first = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const unregisterFirst = registry.register(first.entry);
      unregisterFirst();
      const second = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      registry.register(second.entry);

      unregisterFirst();
      expect(registry.topmost()).toBe(second.entry);
    });

    it("unsubscribing an Escape listener twice is a no-op", () => {
      const off = registry.onEscapeHandled(() => undefined);
      off();
      off();
      expect(registry.topmost()).toBeNull();
    });

    it("registering on a destroyed registry installs nothing", () => {
      registry.destroy();
      const fake = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const unregister = registry.register(fake.entry);
      expect(installed("mousedown")).toBe(0);
      expect(installed("keydown")).toBe(0);
      unregister();
    });

    it("unregister is idempotent", () => {
      const entry = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const unregister = registry.register(entry.entry);
      unregister();
      unregister();
      expect(registry.topmost()).toBeNull();
    });
  });

  // ───────────────────────── listener lifetime ─────────────────────────

  describe("listener lifetime", () => {
    it("a mousedown entry installs the capture mousedown listener and Escape only", () => {
      registry.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
      expect(installed("mousedown")).toBe(1);
      expect(installed("click")).toBe(0);
      expect(installed("keydown")).toBe(1);
    });

    it("a click entry installs the capture and bubble click listeners and Escape", () => {
      registry.register(
        makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" }).entry,
      );
      // Two halves, one phase: capture decides outside presses (a target's
      // own stopPropagation cannot hide them), bubble decides inside ones.
      expect(installed("click")).toBe(2);
      expect(installed("mousedown")).toBe(0);
      expect(installed("keydown")).toBe(1);
      const captures = addSpy.mock.calls
        .filter((call: unknown[]) => call[0] === "click")
        .map((call: unknown[]) => call[2] ?? false)
        .sort();
      expect(captures).toEqual([false, true]);
    });

    it("removes each listener type independently when its last entry goes away", () => {
      const mouse = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const click = makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" });
      const unregisterMouse = registry.register(mouse.entry);
      registry.register(click.entry);

      unregisterMouse();
      expect(removed("mousedown")).toBe(1);
      expect(removed("click")).toBe(0);
      expect(removed("keydown")).toBe(0);
    });

    it("removes the click listener independently of the other phases", () => {
      const mouse = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      const click = makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" });
      registry.register(mouse.entry);
      const unregisterClick = registry.register(click.entry);

      unregisterClick();
      expect(removed("click")).toBe(2);
      expect(removed("mousedown")).toBe(0);
      // The Escape listener is driven by live entry count, not by phase.
      expect(removed("keydown")).toBe(0);
    });

    it("removes the capture flag with the listener", () => {
      registry.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
      registry.destroy();
      const add = addSpy.mock.calls.find((call: unknown[]) => call[0] === "mousedown");
      const remove = removeSpy.mock.calls.find(
        (call: unknown[]) => call[0] === "mousedown",
      );
      expect(add?.[2]).toBe(true);
      expect(remove?.[2]).toBe(true);
    });

    it("removes the click capture listener with its capture flag", () => {
      registry.register(
        makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" }).entry,
      );
      registry.destroy();
      const clickAdds = addSpy.mock.calls.filter(
        (call: unknown[]) => call[0] === "click",
      );
      const clickRemoves = removeSpy.mock.calls.filter(
        (call: unknown[]) => call[0] === "click",
      );
      expect(clickAdds.some((call: unknown[]) => call[2] === true)).toBe(true);
      expect(clickRemoves.some((call: unknown[]) => call[2] === true)).toBe(true);
    });

    it("destroy removes every installed listener and is idempotent", () => {
      registry.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
      registry.register(
        makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" }).entry,
      );
      registry.destroy();
      registry.destroy();
      expect(removed("mousedown")).toBe(1);
      expect(removed("click")).toBe(2);
      expect(removed("keydown")).toBe(1);
      // No listener survives: a press has no effect.
      const outside = panel();
      press(outside, "mousedown");
      expect(registry.topmost()).toBeNull();
    });

    it("destroy on a registry that never installed anything is a no-op", () => {
      registry.destroy();
      expect(removed("mousedown")).toBe(0);
      expect(removed("click")).toBe(0);
      expect(removed("keydown")).toBe(0);
    });

    it("shares one registry per map and tears it down on map unload", () => {
      const { map, fireUnload } = makeUnloadMap();
      const shared = ensureOverlayRegistry(map);
      expect(ensureOverlayRegistry(map)).toBe(shared);
      shared.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
      expect(shared.topmost()).not.toBeNull();
      fireUnload();
      expect(shared.topmost()).toBeNull();

      // A destroyed registry is not handed out again: a component that
      // registers after a map unload gets a working dispatcher, not a dead one.
      const revived = ensureOverlayRegistry(map);
      expect(revived).not.toBe(shared);
      revived.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
      press(panel(), "mousedown");
      expect(revived.lastPressInside()).toBe(false);
    });
  });

  // ─────────────────────────── containment ───────────────────────────

  describe("containment", () => {
    it("resolves no owner for a missing or non-Node target", () => {
      registry.register(
        makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS, panels: () => [panel()] }).entry,
      );
      expect(registry.owningEntry(null)).toBeNull();
      expect(registry.owningEntry(window)).toBeNull();
    });

    it("accepts the panel, its descendants and its portals; rejects outsiders", () => {
      const own = panel("own");
      const inner = child(own);
      const portal = panel("portal");
      const portalRow = child(portal);
      const outside = panel("outside");
      const entry = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [own],
      }).entry;
      // The portalled list is attributed through the trigger it was mounted
      // for; the trigger lives in the panel that owns the overlay.
      portalReleases.push(registerPortalRoot(portal, child(own)));

      expect(registry.contains(entry, own)).toBe(true);
      expect(registry.contains(entry, inner)).toBe(true);
      expect(registry.contains(entry, portalRow)).toBe(true);
      expect(registry.contains(entry, outside)).toBe(false);
      expect(registry.contains(entry, document)).toBe(false);
      expect(registry.contains(entry, null)).toBe(false);
    });

    it("reads the live panels: a rebuilt panel still counts as inside", () => {
      const firstPanel = panel("first");
      let current = firstPanel;
      const entry = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [current],
      }).entry;
      registry.register(entry);

      press(child(current), "mousedown");
      expect(entry.isOpen()).toBe(true);

      const rebuilt = panel("rebuilt");
      current = rebuilt;
      press(child(rebuilt), "mousedown");
      expect(entry.isOpen()).toBe(true);
      press(firstPanel, "mousedown");
      expect(entry.isOpen()).toBe(false);
    });

    // --- owningEntry containment walk (moved here from dismiss.ts by #1011) ---

    it("returns the open entry whose panel contains the node", () => {
      const own = panel("own");
      const entry = makeEntry({ id: OVERLAY_IDS.LAYER_STYLE, panels: () => [own] });
      registry.register(entry.entry);
      expect(registry.owningEntry(child(own))).toBe(entry.entry);
    });

    it("returns null when the node sits in a closed entry panel", () => {
      // Only the OPEN set is walked: a closed entry panel is not owned.
      const own = panel("own");
      const entry = makeEntry({ id: OVERLAY_IDS.LAYER_STYLE, panels: () => [own] });
      registry.register(entry.entry);
      entry.entry.close({ restoreFocus: false });
      expect(registry.owningEntry(child(own))).toBeNull();
    });

    it("returns null for a null target without walking the open set", () => {
      const walkSpy = vi.spyOn(
        asDouble<{ orderedOpenEntries: () => unknown }>(registry),
        "orderedOpenEntries",
      );
      expect(registry.owningEntry(null)).toBeNull();
      expect(walkSpy).not.toHaveBeenCalled();
    });
  });
});
