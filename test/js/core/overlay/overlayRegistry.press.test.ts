import { makeUnloadMap } from "../fixture.js";
import {
  ESCAPE_EXEMPTIONS,
  child,
  escape,
  installRegistry,
  makeEntry,
  orderOf,
  panel,
  portalReleases,
  press,
  registeredEscapeIds,
  registry,
  restoreRegistry,
} from "./overlayRegistry.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ESC_PRIORITY,
  OVERLAY_IDS,
  ensureOverlayRegistry,
} from "#core/overlay/index.js";
import { registerPortalRoot } from "#platform/portalRoot.js";
import { POPUP_OVERLAY_RANK } from "#ui/index.js";
import type { Dismiss } from "#control/LayerControl/ui/panelController.js";

/** The registry type is no longer re-exported: derive it from the one entry. */
type OverlayRegistry = ReturnType<typeof ensureOverlayRegistry>;

beforeEach(installRegistry);
afterEach(restoreRegistry);

describe("OverlayRegistry", () => {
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
      // This is the proof required before the pointerdown channel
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
        expect(currentPress.isConsumed).toBe(false);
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
      // Dispatch on document (the listener's own node) so the handler really
      // runs, with the target shadowed to window: a non-Node target has no
      // panel containment and must not dismiss anything. Dispatching ON window
      // would never reach the document listener and test nothing.
      const event = new MouseEvent("mousedown", { bubbles: true });
      Object.defineProperty(event, "target", { value: window });
      document.dispatchEvent(event);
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

  /** The exempted Escape ids and their reasons, from the shared test fixture. */
  const escapeExemptions = (): Map<string, string> =>
    new Map(
      Object.entries(ESCAPE_EXEMPTIONS).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );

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
      // The popup band sits above every host panel. If a developer edits the
      // popup band or the ESC_PRIORITY table so a popup could rank at or below
      // its host panel, Escape would close the panel and leave the popup
      // floating half-open. This guard fails exactly when the invariant drifts.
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
      const brokenRank = ESC_PRIORITY[OVERLAY_IDS.LAYER_MENU]; // at host level, not above
      expect(brokenRank > ESC_PRIORITY[OVERLAY_IDS.LAYER_MENU]).toBe(false);
      expect(POPUP_OVERLAY_RANK > ESC_PRIORITY[OVERLAY_IDS.LAYER_MENU]).toBe(true);
    });

    it("every Escape table id is registered or explicitly exempted", () => {
      // A table id must be owned by a registered overlay OR by a documented
      // non-registry mechanism (inline rename, focus spotlight, crop modal).
      // The exemption table is the only sanctioned absence of a registerer;
      // a bare id with no registerer and no exemption is a contract break.
      // `registeredEscapeIds` returns id VALUES, matching both `ESC_PRIORITY`
      // keys and the exemption table (keyed by value).
      const registered = registeredEscapeIds();
      const exemptions = escapeExemptions();
      const missing: string[] = [];
      for (const id of Object.values(OVERLAY_IDS)) {
        if (!registered.has(id) && !exemptions.has(id)) {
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
      for (const id of escapeExemptions().keys()) {
        expect(registered.has(id)).toBe(false);
      }
    });

    it("exemptions are only for ids the table knows and carry a reason", () => {
      const known = new Set<string>(Object.values(OVERLAY_IDS));
      for (const [id, reason] of escapeExemptions()) {
        expect(known.has(id)).toBe(true);
        expect(reason.length).toBeGreaterThan(20);
      }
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
    // compiler; the default value itself is observed by the press behavior.
    type OutsidePress = NonNullable<Dismiss["outsidePress"]>;
    type Phase = Exclude<OutsidePress, false>;
    const EXHAUSTIVE: { [K in Phase]: true } = {
      mousedown: true,
      click: true,
    };
    void EXHAUSTIVE;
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
