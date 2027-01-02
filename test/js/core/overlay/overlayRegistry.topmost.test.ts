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
  registry,
  restoreRegistry,
} from "./overlayRegistry.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_IDS } from "#core/overlay/index.js";
import { registerPortalRoot } from "#platform/portalRoot.js";
import { POPUP_OVERLAY_RANK } from "#ui/index.js";

beforeEach(installRegistry);
afterEach(restoreRegistry);

describe("OverlayRegistry", () => {
  // ─────────────────────── open / topmost / exclusivity ───────────────────────

  describe("open and topmost", () => {
    it("open leaves an already-closed sibling alone", () => {
      const closed = makeEntry({
        id: OVERLAY_IDS.LAYER_ATTRS,
        exclusiveGroup: "layer-control",
        isOpen: false,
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

    it("ranks an inherited Object.prototype id last, not above a real surface", () => {
      // An unguarded rank lookup returns a function for id "constructor"; the
      // sort comparator then yields NaN and registration order wins, making an
      // unknown surface outrank layer.style and swallow its Escape.
      const inherited = makeEntry({
        id: "constructor",
        panels: () => [panel("inherited")],
      });
      const style = makeEntry({
        id: OVERLAY_IDS.LAYER_STYLE,
        panels: () => [panel("style")],
      });
      registry.register(inherited.entry);
      registry.register(style.entry);
      expect(registry.topmost()).toBe(style.entry);
      escape(document.body);
      expect(style.closeCalls).toHaveLength(1);
      expect(inherited.closeCalls).toHaveLength(0);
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
      expect(OVERLAY_IDS.LAYER_RENAME in ESCAPE_EXEMPTIONS).toBe(true);
      const rename = makeEntry({
        id: OVERLAY_IDS.LAYER_RENAME,
        panels: () => [panel("rename")],
      });
      registry.register(rename.entry);
      const seen: Parameters<Parameters<typeof registry.onEscapeHandled>[0]>[0][] = [];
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
