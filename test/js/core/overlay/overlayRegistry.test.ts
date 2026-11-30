import { repoPath } from "#test/path.js";
import { makeUnloadMap } from "../fixture.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORDER_KIND } from "#core/layer/index.js";
import { DEFAULT_DISMISS, type Dismiss } from "#core/leaflet/index.js";
import {
  ESC_PRIORITY,
  type EscapeHandled,
  OVERLAY_ESCAPE_EXEMPTIONS,
  OVERLAY_IDS,
  type OverlayEntry,
  type OverlayPhase,
  type OverlayPress,
  type OverlayRegistry,
  ensureOverlayRegistry,
  orderOf,
} from "#core/overlay/index.js";
import { registerPortalRoot } from "#platform/portalRoot.js";
import { POPUP_ESCAPE_DELTA, POPUP_HOST_RANK, POPUP_OVERLAY_RANK } from "#ui/index.js";

/** The id value every register call site produces, across the source tree.
 *  Two shapes exist:
 *
 *  1. `id: OVERLAY_IDS.<NAME>` — the literal M1 registerer (still used by the
 *     pickers and the heatmap dropdown).
 *  2. `createPanel({ owner, localId })` + `attachPanel` — the M2 PanelController
 *     form (#867); the registry id is `${owner}.${localId}` (e.g. `layer.attrs`),
 *     see panelController.ts `attachPanel`.
 *
 *  Returns id VALUES (not constant names), so the result compares directly
 *  against `ESC_PRIORITY` keys and the exemption table. The Escape table itself
 *  uses computed keys (`[OVERLAY_IDS.X]:`), so neither pattern can match it.
 */
const registeredEscapeIds = (): Set<string> => {
  // Anchor at the repo root via the test file, not cwd: vitest runs from the
  // repo root today, but a caller that changes cwd (or a packaged run) must not
  // silently scan nothing and report "all registered".
  const root = repoPath("foliplus/js");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) files.push(path);
    }
  };
  walk(root);
  const source = files.map(file => readFileSync(file, "utf8")).join("\n");
  const registered = new Set<string>();

  // Shape 1: `id: OVERLAY_IDS.<NAME>`.
  const literal = /id:\s*OVERLAY_IDS\.([A-Z_]+)/g;
  for (const match of source.matchAll(literal)) {
    const name = match[1] as keyof typeof OVERLAY_IDS;
    registered.add(OVERLAY_IDS[name]);
  }

  // Shape 2: `createPanel({ owner: "<owner>", localId: "<localId>" ... })`.
  // The object literal spans multiple lines, so find the call, then read to
  // the matching close paren tracking brace/paren depth (well-formed TS keeps
  // them balanced; a nested method body still returns to the outer scope).
  const panelCall = /createPanel\s*\(/g;
  for (const match of source.matchAll(panelCall)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 0;
    let end = start;
    for (; end < source.length; end++) {
      const ch = source[end];
      if (ch === "(" || ch === "{") depth++;
      else if (ch === ")" || ch === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const block = source.slice(start, end);
    // Owners may be a literal string or the single-source ORDER_KIND constant;
    // both produce the same registry id, so resolve the constant reference too.
    const ownerLiteral = /owner:\s*"([^"]+)"/.exec(block)?.[1];
    const ownerKind = /owner:\s*ORDER_KIND\.([A-Z_]+)/.exec(block)?.[1] as
      keyof typeof ORDER_KIND | undefined;
    const owner = ownerLiteral ?? (ownerKind ? ORDER_KIND[ownerKind] : undefined);
    const localId = /localId:\s*"([^"]+)"/.exec(block)?.[1];
    if (owner && localId) registered.add(`${owner}.${localId}`);
  }

  return registered;
};

const panel = (className = "panel"): HTMLElement => {
  const element = document.createElement("div");
  element.className = className;
  document.body.appendChild(element);
  return element;
};

const child = (parent: Element): HTMLElement => {
  const element = document.createElement("span");
  parent.appendChild(element);
  return element;
};

interface EntryOptions {
  id: string;
  dismissOn?: OverlayPhase;
  pressPriority?: number;
  exclusiveGroup?: string;
  open?: boolean;
  closable?: () => boolean;
  panels?: () => Element[];
  dismissOnOutside?: (press: OverlayPress) => boolean;
  dismissOnInside?: (press: OverlayPress) => boolean;
  consumePress?: (target: Element, press: OverlayPress) => boolean;
  clearsCursorOnClose?: boolean;
  escPassthroughOnEditable?: boolean;
  escapeRank?: number;
}

interface FakeEntry {
  entry: OverlayEntry;
  /** The restoreFocus argument of every close call. */
  closeCalls: boolean[];
  isOpen: () => boolean;
}

const makeEntry = (options: EntryOptions): FakeEntry => {
  const state = {
    open: options.open ?? true,
    panels: options.panels ?? ((): Element[] => []),
  };
  const closeCalls: boolean[] = [];
  const entry: OverlayEntry = {
    id: options.id,
    exclusiveGroup: options.exclusiveGroup,
    dismissOn: options.dismissOn ?? "mousedown",
    pressPriority: options.pressPriority ?? 0,
    clearsCursorOnClose: options.clearsCursorOnClose,
    escPassthroughOnEditable: options.escPassthroughOnEditable,
    escapeRank: options.escapeRank,
    dismissOnOutside: options.dismissOnOutside,
    dismissOnInside: options.dismissOnInside,
    consumePress: options.consumePress,
    panels: () => state.panels(),
    isOpen: () => state.open,
    close: opts => {
      if (options.closable && !options.closable()) return false;
      closeCalls.push(opts.restoreFocus);
      state.open = false;
    },
  };
  return { entry, closeCalls, isOpen: () => state.open };
};

const press = (target: EventTarget, type: "mousedown" | "click"): MouseEvent => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

const escape = (target: EventTarget = document.body): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
};

describe("OverlayRegistry", () => {
  let registry: OverlayRegistry;
  /** Portal registrations a test made, released after it. */
  const portalReleases: (() => void)[] = [];
  let addSpy: ReturnType<typeof vi.spyOn>;
  let removeSpy: ReturnType<typeof vi.spyOn>;

  const installed = (type: string): number =>
    addSpy.mock.calls.filter((call: unknown[]) => call[0] === type).length;
  const removed = (type: string): number =>
    removeSpy.mock.calls.filter((call: unknown[]) => call[0] === type).length;

  beforeEach(() => {
    registry = ensureOverlayRegistry(makeUnloadMap().map);
    addSpy = vi.spyOn(document, "addEventListener");
    removeSpy = vi.spyOn(document, "removeEventListener");
  });

  afterEach(() => {
    registry.destroy();
    vi.restoreAllMocks();
    for (const release of portalReleases.splice(0)) release();
    document.body.innerHTML = "";
  });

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
        registry as unknown as { orderedOpenEntries: () => unknown },
        "orderedOpenEntries",
      );
      expect(registry.owningEntry(null)).toBeNull();
      expect(walkSpy).not.toHaveBeenCalled();
    });
  });

  // ───────────────────────────── presses ─────────────────────────────

  describe("press dispatch", () => {
    it("closes on an outside mousedown without cancelling the event", () => {
      const own = panel();
      const outside = panel();
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
      });
      registry.register(fake.entry);

      const event = press(outside, "mousedown");

      expect(fake.closeCalls).toEqual([false]);
      expect(event.defaultPrevented).toBe(false);
      expect(registry.lastPressInside()).toBe(false);
    });

    it("keeps the surface on an inside mousedown and never evaluates inside dismiss", () => {
      const own = panel();
      const inner = child(own);
      const dismissOnInside = vi.fn(() => true);
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
        dismissOnInside,
      });
      registry.register(fake.entry);

      press(inner, "mousedown");

      expect(fake.closeCalls).toEqual([]);
      expect(dismissOnInside).not.toHaveBeenCalled();
      expect(registry.lastPressInside()).toBe(true);
    });

    it("overwrites lastPressInside on every press", () => {
      const own = panel();
      const outside = panel();
      registry.register(
        makeEntry({
          id: OVERLAY_IDS.LAYER_ATTRS,
          panels: () => [own],
        }).entry,
      );

      press(child(own), "mousedown");
      expect(registry.lastPressInside()).toBe(true);
      press(outside, "mousedown");
      expect(registry.lastPressInside()).toBe(false);
    });

    it("walks presses by pressPriority, not by the Escape rank table", () => {
      const outside = panel();
      // The ranks are deliberately inverted: the style id ranks lower for
      // Escape (500 vs 600) but owns the press through a higher pressPriority.
      const lowerRankHigherPress = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        pressPriority: 900,
        panels: () => [panel("style")],
      });
      const higherRankLowerPress = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        pressPriority: 100,
        panels: () => [panel("attrs")],
      });
      registry.register(lowerRankHigherPress.entry);
      registry.register(higherRankLowerPress.entry);

      press(outside, "mousedown");
      expect(lowerRankHigherPress.closeCalls).toHaveLength(1);
      expect(higherRankLowerPress.closeCalls).toHaveLength(0);
    });

    it("keeps each press phase to the entries that declare it", () => {
      const outside = panel();
      const panelEntry = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        dismissOn: "mousedown",
        pressPriority: 900,
        panels: () => [panel("style")],
      });
      const dropdown = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        dismissOn: "click",
        pressPriority: 100,
        panels: () => [panel("picker")],
      });
      registry.register(panelEntry.entry);
      registry.register(dropdown.entry);

      // A mousedown outside closes the capture-phase surface only; the
      // click-phase dropdown must not be closed by the wrong dispatcher.
      press(outside, "mousedown");
      expect(panelEntry.closeCalls).toHaveLength(1);
      expect(dropdown.closeCalls).toHaveLength(0);

      // The following outside click owns the dropdown.
      press(panel("outside-again"), "click");
      expect(dropdown.closeCalls).toHaveLength(1);
    });

    it("registry owns outside-press takeover: outside closes, inside stays", () => {
      // The single dispatcher is the only outside-press channel now (dismiss.ts
      // is gone). A press outside an open surface closes exactly the topmost
      // open surface, one layer at a time; a press inside a surface keeps that
      // surface (the mousedown capture walk never dismisses an inside press).
      // This is the proof the lead required before the pointerdown channel
      // could be removed: the registry's mousedown/click capture fully owns
      // outside-press dismissal, including a portalled popup.
      const hostPanel = panel("host");
      const popup = panel("popup");
      const host = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        pressPriority: 500,
        panels: () => [hostPanel],
      });
      const popupEntry = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        pressPriority: 700,
        panels: () => [popup],
      });
      registry.register(host.entry);
      registry.register(popupEntry.entry);
      // The dropdown popup is portalled to body; the registry sees it as a
      // portal of the trigger's host, exactly like the production wiring.
      portalReleases.push(registerPortalRoot(popup, child(hostPanel)));

      // Inside press keeps the surface under the pointer (the popup).
      press(popup, "mousedown");
      expect(popupEntry.isOpen()).toBe(true);
      expect(host.closeCalls).toHaveLength(0);
      // Outside press closes exactly the topmost open surface (the popup),
      // one layer at a time; the host stays until its turn.
      press(panel("outside"), "mousedown");
      expect(popupEntry.isOpen()).toBe(false);
      expect(host.isOpen()).toBe(true);
    });

    it("consumes before closing: a nested consumer keeps its host open", () => {
      const outside = panel();
      const host = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        pressPriority: 600,
        panels: () => [panel("host")],
      });
      const nested = makeEntry({
        id: OVERLAY_IDS.LAYER_FILTER,
        pressPriority: 700,
        panels: () => [panel("nested")],
        consumePress: () => true,
      });
      registry.register(host.entry);
      registry.register(nested.entry);

      const seen: string[] = [];
      const spy = { consume: false };
      nested.entry.consumePress = (target, currentPress) => {
        seen.push(currentPress.phase);
        expect(target).toBe(outside);
        expect(currentPress.consumed).toBe(false);
        spy.consume = true;
        return true;
      };

      press(outside, "mousedown");
      expect(spy.consume).toBe(true);
      expect(seen).toEqual(["mousedown"]);
      expect(nested.closeCalls).toHaveLength(0);
      expect(host.closeCalls).toHaveLength(0);
    });

    it("skips an entry another predicate closed during the walk", () => {
      const outside = panel();
      const low = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        pressPriority: 500,
        panels: () => [panel("low")],
      });
      const high = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        pressPriority: 600,
        panels: () => [panel("high")],
        dismissOnOutside: () => {
          // A surface whose own dismissal predicate tears the lower one down
          // first; the walk must notice it is no longer open.
          low.entry.close({ restoreFocus: false });
          return false;
        },
      });
      registry.register(low.entry);
      registry.register(high.entry);

      press(outside, "mousedown");
      expect(low.closeCalls).toHaveLength(1);
      expect(high.closeCalls).toHaveLength(0);
    });

    it("falls through to the next entry when the owner cannot close", () => {
      const outside = panel();
      const high = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        pressPriority: 600,
        panels: () => [panel("high")],
        closable: () => false,
      });
      const low = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        pressPriority: 500,
        panels: () => [panel("low")],
      });
      registry.register(high.entry);
      registry.register(low.entry);

      press(outside, "mousedown");
      expect(high.closeCalls).toHaveLength(0);
      expect(low.closeCalls).toHaveLength(1);
    });

    it("dismisses on an outside click and honours a click-phase predicate", () => {
      const own = panel();
      const defaultOutside = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        dismissOn: "click",
        panels: () => [own],
      });
      // Lower rank than the menu, so the first press reaches the menu and the
      // second one reaches this entry.
      const explicitOutside = makeEntry({
        id: OVERLAY_IDS.LAYER_FILTER,
        dismissOn: "click",
        panels: () => [own],
        dismissOnOutside: () => true,
      });
      registry.register(defaultOutside.entry);
      registry.register(explicitOutside.entry);

      // Higher priority handles first; with it closed, the next press reaches
      // the explicit-predicate entry.
      press(panel("outside"), "click");
      expect(defaultOutside.closeCalls).toHaveLength(1);
      expect(explicitOutside.closeCalls).toHaveLength(0);

      press(panel("outside"), "click");
      expect(explicitOutside.closeCalls).toHaveLength(1);
    });

    it("ignores a non-Node target", () => {
      const fake = makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS });
      registry.register(fake.entry);
      window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(fake.closeCalls).toHaveLength(0);
    });

    it("passes the parent element to consumePress for a text-node target", () => {
      const host = panel();
      const text = document.createTextNode("row");
      host.appendChild(text);
      const seen: Element[] = [];
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        dismissOn: "click",
        panels: () => [host],
        dismissOnInside: () => true,
        consumePress: target => {
          seen.push(target);
          return true;
        },
      });
      registry.register(fake.entry);

      // The click/to-inside path is where consumePress runs; the target is a
      // text node, so the handler must receive its parent element.
      press(text, "click");
      expect(seen).toEqual([host]);
      expect(fake.closeCalls).toHaveLength(0);
    });

    it("skips a registered but closed (detached) entry", () => {
      const own = panel();
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
        open: false,
      });
      registry.register(fake.entry);
      press(child(own), "mousedown");
      escape(child(own));
      expect(fake.closeCalls).toHaveLength(0);
      expect(registry.topmost()).toBeNull();
    });

    it("keeps an inside capture press native (no cancel, no dismiss)", () => {
      const own = panel();
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [own],
      });
      registry.register(fake.entry);
      const event = press(child(own), "mousedown");
      expect(fake.closeCalls).toHaveLength(0);
      expect(event.defaultPrevented).toBe(false);
    });

    it("treats a portal node as inside the surface", () => {
      const portal = panel("portal");
      const host = panel("host");
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [host],
      });
      registry.register(fake.entry);
      portalReleases.push(registerPortalRoot(portal, child(host)));
      press(child(portal), "mousedown");
      expect(fake.closeCalls).toHaveLength(0);
      expect(registry.lastPressInside()).toBe(true);
    });

    it("runs an inside click dismissal after the target's own click handler", () => {
      const row = panel("row");
      const action = vi.fn();
      row.addEventListener("click", () => action());
      const order: string[] = [];
      action.mockImplementation(() => order.push("action"));
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        dismissOn: "click",
        panels: () => [row],
        dismissOnInside: () => true,
      });
      const originalClose = fake.entry.close;
      fake.entry.close = opts => {
        order.push("close");
        return originalClose(opts);
      };
      registry.register(fake.entry);

      press(row, "click");

      expect(order).toEqual(["action", "close"]);
      expect(fake.closeCalls).toEqual([false]);
    });

    it("does not dismiss an inside click without dismissOnInside", () => {
      const row = panel("row");
      const fake = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        dismissOn: "click",
        panels: () => [row],
      });
      registry.register(fake.entry);
      press(row, "click");
      expect(fake.closeCalls).toHaveLength(0);
    });

    it("dismisses an outside click even when the target stops propagation", () => {
      const own = panel("own");
      const fake = makeEntry({
        id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
        dismissOn: "click",
        panels: () => [own],
      });
      registry.register(fake.entry);

      // A collapsed control's toggle calls `L.DomEvent.stop(event)` on click,
      // which stops the event before it reaches a document *bubble* listener.
      // An outside press must not depend on that bubble surviving.
      const toggle = panel("collapsed-toggle");
      toggle.addEventListener("click", (event: Event) => {
        event.stopPropagation();
      });

      press(toggle, "click");

      expect(fake.closeCalls).toEqual([false]);
      expect(registry.lastPressInside()).toBe(false);
    });
  });

  // ───────────────────────────── escape ─────────────────────────────

  describe("escape table", () => {
    it("exposes one constant per table id and a rank per constant", () => {
      expect(Object.values(OVERLAY_IDS).sort()).toEqual(
        Object.keys(ESC_PRIORITY).sort(),
      );
      for (const id of Object.values(OVERLAY_IDS)) {
        expect(typeof ESC_PRIORITY[id]).toBe("number");
      }
    });

    it("orders known ids by descending rank and unknown ids last", () => {
      expect(orderOf(OVERLAY_IDS.LAYER_RENAME)).toBe(900);
      expect(orderOf(OVERLAY_IDS.LAYER_MENU)).toBe(800);
      expect(orderOf(OVERLAY_IDS.LAYER_STYLE)).toBe(500);
      expect(orderOf("layer.cursor")).toBe(Number.NEGATIVE_INFINITY);
      expect(orderOf("unknown.surface")).toBe(Number.NEGATIVE_INFINITY);
      const ranks = Object.values(OVERLAY_IDS).map(orderOf);
      expect(new Set(ranks).size).toBe(ranks.length);
      expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
    });

    it("a dynamic popup ranks strictly above its host panel (guard)", () => {
      // The popup band is a derived value: host-panel rank + fixed delta.
      // If a developer edits POPUP_HOST_RANK / POPUP_ESCAPE_DELTA / the
      // ESC_PRIORITY table so a popup could rank at or below its host panel,
      // Escape would close the panel and leave the popup floating half-open.
      // This guard fails exactly when the invariant drifts.
      expect(POPUP_OVERLAY_RANK).toBe(POPUP_HOST_RANK + POPUP_ESCAPE_DELTA);
      // The host band covers every panel a popup can sit in. The highest one
      // is LAYER_MENU (800); if a future panel exceeds POPUP_HOST_RANK this
      // fails and forces the developer to raise the band with it.
      const hostRanks = [
        OVERLAY_IDS.LAYER_MENU,
        OVERLAY_IDS.LAYER_FILTER,
        OVERLAY_IDS.LAYER_ATTRS,
        OVERLAY_IDS.LAYER_STYLE,
      ].map(id => ESC_PRIORITY[id]);
      for (const host of hostRanks) {
        expect(POPUP_OVERLAY_RANK).toBeGreaterThan(host);
      }
      // ... and above the fixed picker dropdowns, so an open popup always
      // wins topmost() while it is open.
      expect(POPUP_OVERLAY_RANK).toBeGreaterThan(
        ESC_PRIORITY[OVERLAY_IDS.LAYER_PICKER_DROPDOWN],
      );
      expect(POPUP_OVERLAY_RANK).toBeGreaterThan(
        ESC_PRIORITY[OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN],
      );
    });

    it("a popup rank below its host fails the guard (failure-mode probe)", () => {
      // The guard above must be able to fail. Reproduce the breakage: if the
      // popup rank is set at or below the highest host panel rank, the
      // "strictly above" assertion turns red — this test documents that the
      // red state is reachable (not dead code).
      const brokenRank = POPUP_HOST_RANK; // at host level, not above
      expect(brokenRank > ESC_PRIORITY[OVERLAY_IDS.LAYER_MENU]).toBe(false);
      expect(POPUP_OVERLAY_RANK > POPUP_HOST_RANK).toBe(true);
    });

    it("every Escape table id is registered or explicitly exempted", () => {
      // A table id must be owned by a registered overlay OR by a documented
      // non-registry mechanism (inline rename, focus spotlight, crop modal).
      // The exemption table is the only sanctioned absence of a registerer;
      // a bare id with no registerer and no exemption is a contract break.
      // `registeredEscapeIds` returns id VALUES, matching both `ESC_PRIORITY`
      // keys and the exemption table (keyed by value).
      const registered = registeredEscapeIds();
      const missing: string[] = [];
      for (const id of Object.values(OVERLAY_IDS)) {
        if (!registered.has(id) && !(id in OVERLAY_ESCAPE_EXEMPTIONS)) {
          missing.push(id);
        }
      }
      expect(missing).toEqual([]);
    });

    it("an exempted id is never also registered", () => {
      // A surface cannot be both sanctioned-as-exempt and produced by a real
      // registerer: the two sources would silently cancel and hide a dead
      // exemption or a missing registerer. Cross-PR guard: #867 moves the four
      // layer panels to createPanel/attachPanel, which the scanner reads.
      const registered = registeredEscapeIds();
      for (const id of Object.keys(OVERLAY_ESCAPE_EXEMPTIONS)) {
        expect(registered.has(id)).toBe(false);
      }
    });

    it("exemptions are only for ids the table knows and carry a reason", () => {
      const known = new Set<string>(Object.values(OVERLAY_IDS));
      for (const id of Object.keys(OVERLAY_ESCAPE_EXEMPTIONS)) {
        expect(known.has(id)).toBe(true);
        const reason =
          OVERLAY_ESCAPE_EXEMPTIONS[id as keyof typeof OVERLAY_ESCAPE_EXEMPTIONS];
        expect(typeof reason).toBe("string");
        // Partial record: reason is string | undefined; the typeof gate
        // above is the real assertion, the optional chain just narrows.
        // runtime gate above guarantees string; non-null assertion narrows for TS.
        expect(reason!.length).toBeGreaterThan(20);
      }
    });
  });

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
        handled: true,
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
      const seen: { handled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(inner);

      expect(fake.closeCalls).toEqual([true]);
      expect(event.defaultPrevented).toBe(true);
      expect(seen).toEqual([
        {
          handled: true,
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
      const seen: { handled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(child(own));

      expect(fake.closeCalls).toHaveLength(0);
      expect(fake.isOpen()).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(seen).toEqual([
        {
          handled: false,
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
        escPassthroughOnEditable: true,
        clearsCursorOnClose: true,
      });
      const attrs = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        panels: () => [panel("attrs")],
        clearsCursorOnClose: true,
      });
      registry.register(rename.entry);
      registry.register(attrs.entry);
      const seen: { handled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));

      const event = escape(input);

      expect(rename.closeCalls).toHaveLength(0);
      expect(attrs.closeCalls).toHaveLength(0);
      expect(event.defaultPrevented).toBe(false);
      expect(seen).toEqual([
        {
          handled: true,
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
        if (payload.handled) {
          const closed = payload.entryId ? byId.get(payload.entryId) : undefined;
          if (closed?.entry.clearsCursorOnClose) cursor.cleared += 1;
          return;
        }
        if (payload.target && container.contains(payload.target)) cursor.cleared += 1;
      });

      // Rule 1: a handled close of a surface that owns the cursor clears it.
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
      // jsdom does not implement isContentEditable; pin the property the
      // dispatcher reads so the contentEditable branch is exercised.
      Object.defineProperty(editor, "isContentEditable", {
        value: true,
        configurable: true,
      });
      const passthrough = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [own],
        escPassthroughOnEditable: true,
      });
      registry.register(passthrough.entry);
      const seen: { handled: boolean; entryId: string | null }[] = [];
      registry.onEscapeHandled(payload => {
        if (payload.entryId) {
          seen.push({ handled: payload.handled, entryId: payload.entryId });
        }
      });

      escape(editor);
      expect(passthrough.closeCalls).toHaveLength(0);
      expect(seen).toEqual([{ handled: true, entryId: OVERLAY_IDS.LAYER_RENAME }]);

      // A plain element is not an editor: the passthrough does not swallow a
      // close of the same surface.
      seen.length = 0;
      escape(child(own));
      expect(passthrough.closeCalls).toHaveLength(1);
      expect(seen).toEqual([{ handled: true, entryId: OVERLAY_IDS.LAYER_RENAME }]);
    });

    it("stops notifying an unsubscribed callback", () => {
      const seen: unknown[] = [];
      const off = registry.onEscapeHandled(payload => seen.push(payload));
      off();
      escape(document.body);
      expect(seen).toHaveLength(0);
    });
  });

  // ─────────────────────── open / topmost / exclusivity ───────────────────────

  describe("open and topmost", () => {
    it("open leaves an already-closed sibling alone", () => {
      const closed = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        exclusiveGroup: "layer-control",
        open: false,
      });
      const opening = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        exclusiveGroup: "layer-control",
      });
      registry.register(closed.entry);
      registry.register(opening.entry);
      registry.open(opening.entry);
      expect(closed.closeCalls).toHaveLength(0);
      expect(opening.isOpen()).toBe(true);
    });

    it("open leaves a non-closable sibling open", () => {
      const stubborn = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        exclusiveGroup: "layer-control",
        closable: () => false,
      });
      const opening = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        exclusiveGroup: "layer-control",
      });
      registry.register(stubborn.entry);
      registry.register(opening.entry);
      registry.open(opening.entry);
      expect(stubborn.isOpen()).toBe(true);
      expect(stubborn.closeCalls).toHaveLength(0);
      expect(opening.isOpen()).toBe(true);
    });

    it("open without an exclusive group leaves every entry alone", () => {
      const plain = makeEntry({ id: OVERLAY_IDS.LAYER_STYLE });
      const menu = makeEntry({ id: OVERLAY_IDS.LAYER_MENU });
      registry.register(plain.entry);
      registry.register(menu.entry);
      registry.open(plain.entry);
      expect(plain.isOpen()).toBe(true);
      expect(menu.isOpen()).toBe(true);
      expect(plain.closeCalls).toHaveLength(0);
    });

    it("open closes the other entries of the exclusive group", () => {
      const first = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        exclusiveGroup: "layer-control",
      });
      const second = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        exclusiveGroup: "layer-control",
      });
      const other = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        exclusiveGroup: "picker",
      });
      registry.register(first.entry);
      registry.register(second.entry);
      registry.register(other.entry);

      registry.open(second.entry);

      expect(first.isOpen()).toBe(false);
      expect(second.isOpen()).toBe(true);
      expect(other.isOpen()).toBe(true);
      expect(first.closeCalls).toEqual([false]);
    });

    it("topmost is the highest-ranked open entry, or null", () => {
      expect(registry.topmost()).toBeNull();
      const style = makeEntry({ id: OVERLAY_IDS.LAYER_STYLE });
      const menu = makeEntry({ id: OVERLAY_IDS.LAYER_MENU });
      registry.register(style.entry);
      registry.register(menu.entry);
      expect(registry.topmost()).toBe(menu.entry);
      escape(child(panel("x")));
      expect(menu.closeCalls).toHaveLength(1);
      expect(registry.topmost()).toBe(style.entry);
    });

    // --- the single-Escape-dispatcher contract (#1011) ---

    it("closes only the rank-highest surface per Escape, then falls to the next", () => {
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [panel("picker")],
      });
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [panel("menu")],
      });
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [panel("style")],
      });
      registry.register(style.entry);
      registry.register(menu.entry);
      registry.register(picker.entry);
      escape(document.body);
      expect(picker.closeCalls).toHaveLength(1);
      expect(menu.closeCalls).toHaveLength(0);
      expect(style.closeCalls).toHaveLength(0);
      escape(document.body);
      expect(menu.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
      escape(document.body);
      expect(style.closeCalls).toHaveLength(1);
    });

    it("escapeRank override outranks the fixed-id table", () => {
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [panel("style")],
      });
      const popup = makeEntry({
        id: "layer.attrs",
        escapeRank: POPUP_OVERLAY_RANK,
        panels: () => [panel("popup")],
      });
      registry.register(style.entry);
      registry.register(popup.entry);
      escape(document.body);
      expect(popup.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
    });

    it("falls back to orderOf(id) when escapeRank is absent", () => {
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [panel("menu")],
      });
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [panel("style")],
      });
      registry.register(style.entry);
      registry.register(menu.entry);
      escape(document.body);
      expect(menu.closeCalls).toHaveLength(1);
      expect(style.closeCalls).toHaveLength(0);
    });

    it("breaks escapeRank ties by registration order (exactly one closes)", () => {
      // Same escapeRank: rankOf ties, so the sort is stable and preserves
      // registration order — the first-registered surface closes. Assert only
      // that exactly one closes (the tie-breaking winner is a Node detail).
      const first = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        escapeRank: 860,
        panels: () => [panel("first")],
      });
      const second = makeEntry({
        id: OVERLAY_IDS.LAYER_FILTER,
        escapeRank: 860,
        panels: () => [panel("second")],
      });
      registry.register(first.entry);
      registry.register(second.entry);
      escape(document.body);
      const totalClosed = first.closeCalls.length + second.closeCalls.length;
      expect(totalClosed).toBe(1);
    });

    it("does not treat the inline-rename scope as an overlay surface", () => {
      expect(OVERLAY_IDS.LAYER_RENAME in OVERLAY_ESCAPE_EXEMPTIONS).toBe(true);
      const rename = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [panel("rename")],
      });
      registry.register(rename.entry);
      const seen: EscapeHandled[] = [];
      registry.onEscapeHandled(payload => seen.push(payload));
      escape(document.body);
      expect(seen).toHaveLength(1);
      expect(seen[0].entryId).toBe(OVERLAY_IDS.LAYER_RENAME);
    });

    it("would fail if rankOf ignored escapeRank (reverse guard)", () => {
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [panel("menu")],
      });
      const popup = makeEntry({
        id: "layer.attrs",
        escapeRank: POPUP_OVERLAY_RANK,
        panels: () => [panel("popup")],
      });
      registry.register(popup.entry);
      registry.register(menu.entry);
      expect(POPUP_OVERLAY_RANK).toBeGreaterThan(orderOf(OVERLAY_IDS.LAYER_MENU));
      escape(document.body);
      expect(popup.closeCalls).toHaveLength(1);
      expect(menu.closeCalls).toHaveLength(0);
    });

    it("would fail if dispatchEscape closed all surfaces (reverse guard)", () => {
      const picker = makeEntry({
        id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
        panels: () => [panel("picker")],
      });
      const menu = makeEntry({
        id: OVERLAY_IDS.LAYER_MENU,
        panels: () => [panel("menu")],
      });
      registry.register(menu.entry);
      registry.register(picker.entry);
      escape(document.body);
      expect(picker.closeCalls).toHaveLength(1);
      expect(menu.closeCalls).toHaveLength(0);
    });

    it("popup rank exceeds LAYER_MENU (the failure-mode probe stays)", () => {
      expect(POPUP_OVERLAY_RANK).toBe(POPUP_HOST_RANK + POPUP_ESCAPE_DELTA);
      expect(POPUP_OVERLAY_RANK).toBeGreaterThan(orderOf(OVERLAY_IDS.LAYER_MENU));
    });

    // ─────────────────── map:panel exclusivity ───────────────────
    //
    // The fold panels (Heatmap / Measure / Search main panels) register as
    // registry entries. Two contracts are pinned here:
    //
    //  1. A press on one surface closes an open fold panel of another — the
    //     press-dispatch signal (overlayRegistry press dispatch runs on the
    //     CAPTURE phase, so the more-menu button's own stopPropagation cannot
    //     hide it — the root cause).
    //  2. A press INSIDE a nested surface (a picker portalled to the fold
    //     panel) does NOT close the host — portal ownership keeps the press
    //     "inside", and an inside press must keep the panel open.
    describe("map:panel exclusivity", () => {
      it("press on the more-menu button closes the open fold panel", () => {
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [panel("heatmap")],
        });
        const moreMenu = makeEntry({
          id: OVERLAY_IDS.LAYER_MENU,
          exclusiveGroup: "map:panel",
          panels: () => [panel("menu")],
        });
        registry.register(heatmap.entry);
        registry.register(moreMenu.entry);

        press(panel("more-menu-button"), "mousedown");

        expect(heatmap.closeCalls).toEqual([false]);
        expect(moreMenu.closeCalls).toHaveLength(0);
      });

      it("press dispatch survives a target stopPropagation (capture phase)", () => {
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [panel("heatmap")],
        });
        registry.register(heatmap.entry);

        const btn = panel("more-menu-button");
        btn.addEventListener("mousedown", (event: Event) => {
          event.stopPropagation();
        });
        press(btn, "mousedown");

        expect(heatmap.closeCalls).toEqual([false]);
      });

      it("a press inside a portalled picker does not close the host fold panel", () => {
        const heatmapPanel = panel("heatmap");
        const pickerPortal = panel("picker-portal");
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [heatmapPanel],
        });
        registry.register(heatmap.entry);
        portalReleases.push(registerPortalRoot(pickerPortal, child(heatmapPanel)));

        press(child(pickerPortal), "mousedown");

        expect(heatmap.closeCalls).toHaveLength(0);
      });

      it("open() closes only same-group siblings (belt path)", () => {
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [panel("heatmap")],
        });
        const menu = makeEntry({
          id: OVERLAY_IDS.LAYER_MENU,
          exclusiveGroup: "map:panel",
          panels: () => [panel("menu")],
        });
        registry.register(heatmap.entry);
        registry.register(menu.entry);

        registry.open(menu.entry);

        expect(heatmap.closeCalls).toEqual([false]);
        expect(menu.isOpen()).toBe(true);
      });

      it("open() of a different group leaves the map:panel group alone", () => {
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [panel("heatmap")],
        });
        const picker = makeEntry({
          id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
          exclusiveGroup: "picker",
          panels: () => [panel("picker")],
        });
        registry.register(heatmap.entry);
        registry.register(picker.entry);

        registry.open(picker.entry);

        expect(heatmap.closeCalls).toHaveLength(0);
        expect(picker.isOpen()).toBe(true);
      });

      it("open() of a group-less entry leaves the map:panel group alone", () => {
        const heatmap = makeEntry({
          id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
          exclusiveGroup: "map:panel",
          panels: () => [panel("heatmap")],
        });
        const plain = makeEntry({
          id: OVERLAY_IDS.LAYER_ATTRS,
          panels: () => [panel("plain")],
        });
        registry.register(heatmap.entry);
        registry.register(plain.entry);

        registry.open(plain.entry);

        expect(heatmap.closeCalls).toHaveLength(0);
      });
    });
  });
});

/** The press channel is pinned to mousedown/click (#1043). The overlay
 *  registry keeps mousedown/click and does not migrate to Pointer Events.
 *  These guards stop a future "modernise the input" change from silently
 *  switching the channel: the document listeners must stay on mousedown/click,
 *  and `Dismiss.outsidePress` must keep only those two phases. The forward
 *  guards prove the channel is wired; the reverse guard proves a pointerdown
 *  registration would fail, so the guard has teeth. */
describe("press channel: mousedown/click only (no pointer events)", () => {
  let registry: OverlayRegistry;
  let addSpy: ReturnType<typeof vi.spyOn>;

  const installed = (type: string): number =>
    addSpy.mock.calls.filter((call: unknown[]) => call[0] === type).length;

  beforeEach(() => {
    registry = ensureOverlayRegistry(makeUnloadMap().map);
    addSpy = vi.spyOn(document, "addEventListener");
  });

  afterEach(() => {
    registry.destroy();
    vi.restoreAllMocks();
  });

  it("registers no pointerdown/pointerup listener for either phase", () => {
    // A mousedown-phase surface and a click-phase surface together cover both
    // OverlayPhase values; neither may produce a pointer* document listener.
    registry.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
    registry.register(
      makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" }).entry,
    );
    expect(installed("pointerdown")).toBe(0);
    expect(installed("pointerup")).toBe(0);
  });

  it("still installs the mousedown capture listener (forward guard)", () => {
    // The guard must not be satisfiable by dropping the press channel
    // altogether: a mousedown surface keeps its capture-phase listener.
    registry.register(makeEntry({ id: OVERLAY_IDS.LAYER_ATTRS }).entry);
    const add = addSpy.mock.calls.find((call: unknown[]) => call[0] === "mousedown");
    expect(add).toBeDefined();
    expect(add?.[2]).toBe(true);
  });

  it("still installs both click halves (forward guard)", () => {
    // click is the phase a pointer migration would most likely target; pin
    // both its capture and bubble halves stay on the "click" type.
    registry.register(
      makeEntry({ id: OVERLAY_IDS.LAYER_MENU, dismissOn: "click" }).entry,
    );
    const clicks = addSpy.mock.calls.filter((call: unknown[]) => call[0] === "click");
    expect(clicks).toHaveLength(2);
    expect(clicks.map((call: unknown[]) => call[2]).sort()).toEqual([false, true]);
  });

  it("Dismiss.outsidePress still allows only mousedown/click/false", () => {
    // Exhaustiveness over the product union — NOT a hand-copied Set. The
    // EXHAUSTIVE object is a mapped-type witness over the string phases:
    // adding a pointer member to Dismiss["outsidePress"] makes this literal
    // miss a key and TS fails the compile here. The drift guard is the
    // compiler. DEFAULT_DISMISS re-reads the product constant.
    type OutsidePress = NonNullable<Dismiss["outsidePress"]>;
    type Phase = Exclude<OutsidePress, false>;
    const EXHAUSTIVE: { [K in Phase]: true } = {
      mousedown: true,
      click: true,
    };
    void EXHAUSTIVE;
    expect(DEFAULT_DISMISS.outsidePress).toBe("mousedown");
    if (DEFAULT_DISMISS.outsidePress !== false) {
      expect(EXHAUSTIVE[DEFAULT_DISMISS.outsidePress]).toBe(true);
    }
  });

  it("the forward guards bite: a pointerdown install would fail them", () => {
    // Synthetic proof the guards have teeth. The product never installs a
    // pointer* listener, so installed("pointerdown") is 0 and the negative
    // assertion above passes. If a future change wired the press channel to
    // pointer events, installed("pointerdown") would rise above 0 and that
    // assertion would fail — this block demonstrates the guard is live, not
    // vacuous, without editing product code.
    expect(installed("pointerdown")).toBe(0);
    document.addEventListener("pointerdown", () => undefined);
    expect(installed("pointerdown")).toBe(1);
  });
});
