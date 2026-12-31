import { attachedPanel, findItem, initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import { OVERLAY_IDS, ensureOverlayRegistry } from "#core/overlay/index.js";
import { formatTimestamp } from "#platform/format.js";
import { createScopedTranslator } from "#platform/locale.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

describe("LayerUI attrs", () => {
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
    ui.intentStore.seedValues("isVisible", {});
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

  describe("openAttrsPanel() / closeAttrsPanel()", () => {
    it("its registry entry reports no containment once the panel is gone", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(`.${CONST.CLASSES.ATTRS_PANEL}`) as HTMLElement;
      const entry = ensureOverlayRegistry(map).owningEntry(panel);
      expect(entry?.id).toBe(OVERLAY_IDS.LAYER_ATTRS);
      expect(entry?.panels()).toEqual([panel]);

      ui.closeAttrsPanel(false);

      // A late dispatch after the close asks the same closure, and it reads the
      // live state — containment must be empty, not a detached panel.
      expect(entry?.panels()).toEqual([]);
    });

    it("deleting the layer closes its open attrs panel (LAYER_RETIRED)", () => {
      manager.registerLayer({
        id: "L1",
        name: "Added",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      });
      const item = findItem(ui, "L1");
      ui.openAttrsPanel(item);
      expect(item.querySelector(`.${CONST.CLASSES.ATTRS_PANEL}`)).not.toBeNull();

      expect(manager.deleteLayer("L1")).toBe(true);

      expect(item.querySelector(`.${CONST.CLASSES.ATTRS_PANEL}`)).toBeNull();
      expect(ui.overlayPanel.activeAttrsPanel).toBeNull();
    });

    it("deleting another layer keeps this attrs panel open", () => {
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
      const item = findItem(ui, "L1");
      ui.openAttrsPanel(item);
      expect(item.querySelector(`.${CONST.CLASSES.ATTRS_PANEL}`)).not.toBeNull();

      expect(manager.deleteLayer("L2")).toBe(true);

      expect(item.querySelector(`.${CONST.CLASSES.ATTRS_PANEL}`)).not.toBeNull();
      expect(ui.overlayPanel.activeAttrsPanel?.layerId).toBe("L1");
    });

    const rows = (panel: HTMLElement): Array<[string, string]> =>
      Array.from(panel.querySelectorAll(".foliplus-form-row")).map(
        r =>
          [
            r.querySelector(".foliplus-form-label")!.textContent!,
            r.querySelector(".foliplus-form-control")!.textContent!,
          ] as [string, string],
      );

    it("panel title and row labels come from the injected config, not window.CONFIG", () => {
      // The LayerUI was built under window.CONFIG (name "LayerControl"); swap in
      // a per-test config with its own locale table — every UI read must key off
      // it: the panel aria-label from translate("attributes_layer") and the row label
      // from translate("attr_type").
      ui.translate = createScopedTranslator({
        name: "LayerControl",
        localeCode: "en",
        localeTables: {
          en: {
            "LayerControl.attributes_layer": "ATTRIBUTES PANEL",
            "LayerControl.attr_type": "KIND",
          },
        },
      } as ComponentConfig);

      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);

      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      expect(panel.getAttribute("aria-label")).toBe("ATTRIBUTES PANEL");
      expect(panel.textContent).toContain("KIND");
    });

    it("renders the built-in rows only (nothing registered → no — padding)", () => {
      const item = findItem(ui, "overlay1");

      ui.openAttrsPanel(item);

      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      expect(panel).not.toBeNull();
      expect(panel.getAttribute("role")).toBe("dialog");
      const rendered = rows(panel);
      // translate() falls back to the locale key in jsdom, so assert on keys. The
      // layer name lives in the header, not in the row list; type and feature
      // count stay on the layer row, so the panel carries provenance only.
      const keys = rendered.map(([label]) => label);
      // Nothing registered → no source / no update time. Type, feature count
      // and the registration timestamp are always known, so those rows show.
      expect(keys).toEqual([
        "LayerControl.attr_type",
        "LayerControl.attr_feature_count",
        "LayerControl.attr_created_at",
      ]);
      expect(keys).not.toContain("LayerControl.attr_name");
      expect(panel.querySelector(".foliplus-header-title")!.textContent).toContain(
        "Polygons",
      );
    });

    it("reads name / source / updatedAt / meta from registerLayer opts", () => {
      // A fresh id — `opts.name` only applies on first registration; the
      // registry keeps the existing name for an already-known id (a user
      // rename must survive the provider re-registering).
      manager.registerLayer({
        id: "attr-prov1",
        name: "Parks",
        source: "https://example.com/parks.geojson",
        updatedAt: "2026-09-01T08:00:00Z",
        meta: { area_km2: 12.5 },
      });

      const item = findItem(ui, "attr-prov1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const rendered = rows(panel);

      // The layer name is the panel header now, not a row.
      expect(panel.querySelector(".foliplus-header-title")!.textContent).toContain(
        "Parks",
      );
      expect(rendered).toContainEqual([
        "LayerControl.attr_source",
        "https://example.com/parks.geojson",
      ]);
      expect(rendered.find(([k]) => k === "LayerControl.attr_updated_at")?.[1]).toBe(
        // Expectation built with the same formatTimestamp options, so the
        // assertion holds regardless of the runner's timezone / ICU data.
        new Date("2026-09-01T08:00:00Z").toLocaleString(CONFIG.localeCode, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      );
      expect(rendered).toContainEqual(["area_km2", "12.5"]);
      // No grouping: third-party rows continue the same list, so there is no
      // separator and only one list in the panel.
      expect(item.querySelectorAll(".foliplus-layer-attrs-sep").length).toBe(0);
      expect(item.querySelectorAll(".foliplus-layer-attrs-panel dl").length).toBe(1);
    });

    it("omits the custom-attributes block when meta is empty", () => {
      manager.registerLayer({ id: "overlay1", meta: { empty: "" } });

      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);

      expect(item.querySelectorAll(".foliplus-layer-attrs-sep").length).toBe(0);
      // One block only: a single heading and a single list.
      expect(item.querySelectorAll(".foliplus-header-title").length).toBe(1);
      expect(item.querySelectorAll(".foliplus-layer-attrs-panel dl").length).toBe(1);
    });

    it("formats integer meta without a fraction digit", () => {
      manager.registerLayer({
        id: "attr-int",
        name: "Stats",
        meta: { features: 3 },
      });

      const item = findItem(ui, "attr-int");
      ui.openAttrsPanel(item);

      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );
      expect(rendered).toContainEqual(["features", "3"]);
    });

    it("opens on an unregistered row without provenance rows", () => {
      const ghost = document.createElement("div");
      ghost.className = CONST.CLASSES.LAYER_ITEM;
      ghost.setAttribute(CONST.DATA.LAYER_ID, "ghost");
      attachedPanel(ui).appendChild(ghost);

      ui.openAttrsPanel(ghost);

      const panel = ghost.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      // No registry entry → no source / created / updated rows; the panel
      // still renders (with the empty fallback branches).
      expect(panel).not.toBeNull();
      expect(rows(panel).map(([k]) => k)).not.toContain("LayerControl.attr_source");
    });

    it("continues meta rows in the same list, after the built-in rows", () => {
      manager.registerLayer({ id: "attr-meta1", meta: { area_km2: 12.5 } });

      const item = findItem(ui, "attr-meta1");
      ui.openAttrsPanel(item);

      // One flat list: no separator, no second block heading.
      expect(item.querySelectorAll(".foliplus-layer-attrs-panel dl").length).toBe(1);
      expect(item.querySelectorAll(".foliplus-layer-attrs-sep").length).toBe(0);

      const labels = Array.from(item.querySelectorAll(".foliplus-form-label")).map(
        el => el.textContent,
      );
      expect(labels[labels.length - 1]).toBe("area_km2");
    });

    it("renders metaProvider rows and overrides static meta for the same key", () => {
      const count = 0;
      manager.registerLayer({
        id: "attr-meta1",
        meta: { area_km2: 12.5, features: 0 },
        metaProvider: () => ({ features: count, extra: "dynamic" }),
      });

      const item = findItem(ui, "attr-meta1");
      ui.openAttrsPanel(item);

      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );
      // Static meta + dynamic meta merged; same-key dynamic wins.
      expect(rendered).toContainEqual(["area_km2", "12.5"]);
      expect(rendered).toContainEqual(["features", "0"]);
      expect(rendered).toContainEqual(["extra", "dynamic"]);
    });

    it("refreshes metaProvider rows on LAYER_CONTENT_CHANGED for the same layer", () => {
      let count = 0;
      manager.registerLayer({
        id: "attr-live1",
        meta: { features: 0 },
        metaProvider: () => ({ features: count }),
      });

      const item = findItem(ui, "attr-live1");
      ui.openAttrsPanel(item);

      // Change the count and emit the event; the panel row should refresh.
      count = 7;
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-live1" });

      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );
      expect(rendered).toContainEqual(["features", "7"]);
    });

    it("ignores LAYER_CONTENT_CHANGED for other layers", () => {
      let count = 0;
      manager.registerLayer({
        id: "attr-live2",
        meta: { features: 0 },
        metaProvider: () => ({ features: count }),
      });

      const item = findItem(ui, "attr-live2");
      ui.openAttrsPanel(item);

      count = 5;
      // Emit for a different layer id — the panel should not refresh.
      ui.events.emit("foliplus:layer:content-changed", { id: "other-layer" });

      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );
      expect(rendered).toContainEqual(["features", "0"]);
    });

    it("unsubscribes the count listener when the panel closes", () => {
      const unsubSpy = vi.fn();
      vi.spyOn(ui.events, "on").mockReturnValue(unsubSpy);

      manager.registerLayer({
        id: "attr-live3",
        meta: { features: 0 },
        metaProvider: () => ({ features: 0 }),
      });

      const item = findItem(ui, "attr-live3");
      ui.openAttrsPanel(item);
      expect(ui.overlayPanel.attrsUnsubscribe).toBe(unsubSpy);

      ui.closeAttrsPanel(false);
      expect(unsubSpy).toHaveBeenCalled();
      expect(ui.overlayPanel.attrsUnsubscribe).toBeNull();

      vi.restoreAllMocks();
    });

    it("names the panel in its header and flags the source row as wide", () => {
      manager.registerLayer({
        id: "attr-hero1",
        name: "Parks",
        source: "https://example.com/parks.geojson",
      });

      const item = findItem(ui, "attr-hero1");
      ui.openAttrsPanel(item);

      const header = item.querySelector(".foliplus-panel-header")!;
      expect(header.querySelector(".foliplus-header-title")!.textContent).toContain(
        "Parks",
      );
      // A close affordance sits at the end of the header bar (shared ×).
      expect(header.querySelector(".foliplus-close-btn")).not.toBeNull();
      const wide = item.querySelector(".foliplus-form-control.wide");
      expect(wide!.textContent).toBe("https://example.com/parks.geojson");
    });

    it("formats the timestamp from epoch ms", () => {
      manager.registerLayer({
        id: "attr-time1",
        updatedAt: new Date(Date.UTC(2026, 8, 1, 8, 0, 0)).getTime(),
      });

      const item = findItem(ui, "attr-time1");
      ui.openAttrsPanel(item);

      expect(
        rows(item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement).find(
          ([k]) => k === "LayerControl.attr_updated_at",
        )?.[1],
        // Derived from the same Date + options the implementation formats, so
        // this passes under any runner timezone or ICU build.
      ).toBe(
        new Date(Date.UTC(2026, 8, 1, 8, 0, 0)).toLocaleString(CONFIG.localeCode, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      );
    });

    it("reflects the hidden state in the type row's neighbor set", () => {
      const item = findItem(ui, "overlay1");
      (item.querySelector('input[type="checkbox"]') as HTMLInputElement).checked =
        false;

      ui.openAttrsPanel(item);

      // Visibility is intentionally not listed; the panel still opens and
      // names the layer.
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const labels = Array.from(panel.querySelectorAll(".foliplus-form-label")).map(
        el => el.textContent,
      );
      expect(labels).not.toContain("LayerControl.attr_visible");
      expect(panel.querySelector(".foliplus-header-title")!.textContent).toContain(
        "Polygons",
      );
    });

    it("color basemap shows type and no provenance rows", () => {
      const item = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      ) as HTMLElement;

      ui.openAttrsPanel(item);

      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const keys = rows(panel).map(([label]) => label);
      // No source / timestamp registered → the color basemap's panel shows its
      // type only.
      expect(keys).toEqual(["LayerControl.attr_type"]);
      expect(keys).not.toContain("LayerControl.attr_source");
      // The color basemap's own name still titles the panel (translate() falls back to
      // the key in jsdom).
      expect(panel.querySelector(".foliplus-header-title")!.textContent).toContain(
        "color_map_label",
      );
      expect(keys).not.toContain("LayerControl.attr_updated_at");
    });

    it("names the type row by what the layer is, not by a missing geometry", () => {
      manager.registerLayer({ id: "attr-base1", role: "base" });
      const baseItem = findItem(ui, "attr-base1");
      ui.openAttrsPanel(baseItem);
      expect(
        rows(baseItem.querySelector(".foliplus-layer-attrs-panel") as HTMLElement),
      ).toContainEqual(["LayerControl.attr_type", "LayerControl.type_tile_map"]);

      ui.closeAttrsPanel(false);
      const colorItem = attachedPanel(ui).querySelector(
        `[${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"]`,
      ) as HTMLElement;
      ui.openAttrsPanel(colorItem);
      expect(
        rows(colorItem.querySelector(".foliplus-layer-attrs-panel") as HTMLElement),
      ).toContainEqual(["LayerControl.attr_type", "LayerControl.type_color_map"]);
    });

    it("reads the geometry type from the surface, not the manager snapshot", () => {
      // The panel reads through surfaceFor(layerInfo).geometryType() so a
      // snapshot the manager hasn't stamped yet (invalidateType, or a fresh
      // registration whose render pass hasn't run) still shows the right row.
      manager.registerLayer({
        id: "attr-surface1",
        layer: new window.L.Polygon(),
      });
      const item = findItem(ui, "attr-surface1");
      manager.invalidateType("attr-surface1");
      expect(manager.layerRegistry.get("attr-surface1")!.type).toBeNull();

      ui.openAttrsPanel(item);
      expect(
        rows(item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement),
      ).toContainEqual(["LayerControl.attr_type", "LayerControl.type_polygon"]);
    });

    it("names a custom (iconSvg) layer as custom, not by its underlying geometry", () => {
      // The surface would resolve a data layer's geometry (point / line /
      // polygon); a layer with its own logo is labelled by what it is. Same
      // decision tree as rowView.rowType — a data layer registered with an
      // iconSvg reads as custom in both the row and the panel.
      const logo =
        '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" class="logo"/></svg>';
      manager.registerLayer({
        id: "attr-custom1",
        name: "Ruler",
        iconSvg: logo,
        layer: new window.L.Polygon(),
      });

      const item = findItem(ui, "attr-custom1");
      ui.openAttrsPanel(item);
      expect(
        rows(item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement),
      ).toContainEqual(["LayerControl.attr_type", "LayerControl.type_custom"]);
    });

    it("shows the feature count grouped, without a stray fraction digit", () => {
      vi.spyOn(ui.c, "getFeatureCount").mockReturnValue(1234);

      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);

      const count = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      ).find(([k]) => k.endsWith("attr_feature_count"))?.[1];
      // `comma` is language-agnostic (always en grouping) and the panel passes
      // fractionDigits 0, so the value is exactly "1,234" — not "1,234.0".
      expect(count).toBe("1,234");
    });

    it("shows kept / total for a filtered owner, in the row's own unit", () => {
      const spy = vi
        .spyOn(ui, "translate")
        .mockImplementation((key: string) =>
          key === "attr_feature_count_pair" ? "{kept} / {total}" : key,
        );
      manager.registerLayer({
        id: "pnt_pair",
        name: "Points",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
        filterProvider: () => ({
          dimensions: [
            {
              kind: "range",
              field: "value",
              range: [0, 10],
              step: 1,
            },
          ],
          filter: { kind: "atom", field: "value", op: "between", range: [2, 8] },
          kept: 2500,
          total: 6000,
        }),
        filterSetter: () => {},
      });

      const item = findItem(ui, "pnt_pair");
      ui.openAttrsPanel(item);
      const value = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      ).find(([k]) => k.endsWith("attr_feature_count"))?.[1];
      // Grouped, exact integers from the same filterProvider model the row
      // reads: the panel invents no second count source.
      expect(value).toBe("2,500 / 6,000");
      spy.mockRestore();
    });

    it("shows the single grouped count while no filter is committed", () => {
      const spy = vi
        .spyOn(ui, "translate")
        .mockImplementation((key: string) =>
          key === "attr_feature_count_pair" ? "{kept} / {total}" : key,
        );
      vi.spyOn(ui.c, "getFeatureCount").mockReturnValue(1234);
      manager.registerLayer({
        id: "pnt_unfiltered",
        name: "Points",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
        filterProvider: () => ({
          dimensions: [
            {
              kind: "range",
              field: "value",
              range: [0, 10],
              step: 1,
            },
          ],
          filter: undefined,
          kept: 900,
          total: 1234,
        }),
        filterSetter: () => {},
      });

      const item = findItem(ui, "pnt_unfiltered");
      ui.openAttrsPanel(item);
      const value = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      ).find(([k]) => k.endsWith("attr_feature_count"))?.[1];
      expect(value).toBe("1,234");
      expect(value).not.toContain(" / ");
      spy.mockRestore();
    });

    it("keeps the empty slot when the layer publishes no count", () => {
      const spy = vi
        .spyOn(ui, "translate")
        .mockImplementation((key: string) => (key === "attr_empty" ? "No data" : key));
      vi.spyOn(ui.c, "getFeatureCount").mockReturnValue(null);

      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const value = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      ).find(([k]) => k.endsWith("attr_feature_count"))?.[1];
      expect(value).toBe("No data");
      spy.mockRestore();
    });

    it("builds on the shared panel vocabulary (header, content, form rows)", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;

      expect(panel.classList.contains("foliplus-panel")).toBe(true);
      expect(panel.querySelector(".foliplus-panel-header")).not.toBeNull();
      expect(panel.querySelector(".foliplus-panel-content")).not.toBeNull();
      expect(panel.querySelectorAll(".foliplus-form-row").length).toBeGreaterThan(0);
      expect(panel.querySelectorAll(".foliplus-form-label").length).toBeGreaterThan(0);

      const close = panel.querySelector(".foliplus-close-btn");
      expect(close).not.toBeNull();
      expect(close!.querySelector("svg")).not.toBeNull();
    });

    it("prefers the layer's own iconSvg for the header logo", () => {
      // A non-empty logo: the registry rejects an icon with no content (the
      // allowlist gate treats a bare <svg> as "no icon") and falls through to
      // the geometry glyph, which is what this test must beat. The mark rides
      // on class - the gate keeps presentation attributes, never data-*.
      const logo =
        '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" class="logo"/></svg>';
      manager.registerLayer({ id: "attr-logo1", name: "Logo Layer", iconSvg: logo });

      const item = findItem(ui, "attr-logo1");
      ui.openAttrsPanel(item);

      const icon = item.querySelector(".foliplus-layer-attrs-icon")!.innerHTML;
      // Both marks are this layer's logo; the UNKNOWN/geometry glyphs do not
      // carry either.
      expect(icon).toContain('r="10"');
      expect(icon).toContain('class="logo"');
    });

    it("closeAttrsPanel(setFocus=true) returns focus to the layer row", () => {
      const item = findItem(ui, "overlay1");
      const focusSpy = vi.fn();
      item.focus = focusSpy;

      ui.openAttrsPanel(item);
      ui.closeAttrsPanel(true);

      expect(focusSpy).toHaveBeenCalled();
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
    });

    it("closeAttrsPanel(setFocus=false) does not focus the layer row", () => {
      const item = findItem(ui, "overlay1");
      const focusSpy = vi.fn();
      item.focus = focusSpy;

      ui.openAttrsPanel(item);
      ui.closeAttrsPanel(false);

      expect(focusSpy).not.toHaveBeenCalled();
    });

    it("closeAttrsPanel() is a no-op when no panel is open", () => {
      expect(() => ui.closeAttrsPanel(false)).not.toThrow();
    });

    it("document capture mousedown outside the panel dismisses it", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      expect(item.querySelector(".foliplus-layer-attrs-panel")).not.toBeNull();

      // The handler has to be registered in the *capture* phase, because the
      // layer control stops mousedown from bubbling (Leaflet's
      // disableClickPropagation). Dispatching on `document` cannot prove that —
      // target === currentTarget, so a bubble-phase listener would run too. A
      // wrapper that swallows the bubble, plus a press on its child, does.
      const wrapper = document.createElement("div");
      wrapper.addEventListener("mousedown", e => e.stopPropagation());
      const outside = document.createElement("button");
      wrapper.appendChild(outside);
      document.body.appendChild(wrapper);

      outside.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );

      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      wrapper.remove();
    });

    it("a document-level mousedown (target = document) dismisses the panel", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      expect(item.querySelector(".foliplus-layer-attrs-panel")).not.toBeNull();

      document.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );

      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
    });

    it("mousedown inside the panel does not dismiss it", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      panel.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      expect(item.querySelector(".foliplus-layer-attrs-panel")).not.toBeNull();
    });

    it("records the drag verdict on the press and drops it when the panel closes", () => {
      // The row is the drag source for any press in the row, panel included, and
      // `dragstart` cannot say where the press began — so the registry records
      // the verdict on the press and handleDragStart reads it.
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const registry = ensureOverlayRegistry(map);

      panel.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      expect(registry.lastPressInside()).toBe(true);

      // A press outside closes the panel and clears the verdict, so a stale
      // `true` cannot cancel the next legitimate drag.
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      expect(registry.lastPressInside()).toBe(false);
    });

    it("Escape closes an open attributes panel and returns focus to its row", () => {
      const item = findItem(ui, "overlay1");
      const focusSpy = vi.fn();
      item.focus = focusSpy;

      ui.openAttrsPanel(item);
      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      checkbox.focus();

      // Real keydown: the overlay registry owns Escape now.
      checkbox.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        }),
      );

      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      expect(focusSpy).toHaveBeenCalled();
    });

    it("a menu cannot sit on top of a panel — opening the panel replaces it", () => {
      const item = findItem(ui, "overlay1");

      // Single source (overlayPanel/openSurface.ts): there is no "menu sits on
      // top of a panel" state for an Escape precedence chain to arbitrate. The
      // second open tears the first surface down first.
      ui.openMoreMenu(item);
      const menu = ui.overlayPanel.activeMenu!.menu;
      ui.openAttrsPanel(item);

      expect(ui.overlayPanel.activeMenu).toBeNull();
      expect(menu.isConnected).toBe(false);
      expect(ui.overlayPanel.surface?.kind).toBe("attrs");

      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      checkbox.focus();

      // Real keydown: the overlay registry owns Escape now. One press closes
      // the one surface that is open.
      checkbox.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        }),
      );

      expect(ui.overlayPanel.surface).toBeNull();
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
    });

    it("closes the previously open panel before opening a new one", () => {
      const a = findItem(ui, "overlay1");
      const b = findItem(ui, "base1");

      ui.openAttrsPanel(a);
      ui.openAttrsPanel(b);

      expect(a.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      expect(b.querySelectorAll(".foliplus-layer-attrs-panel").length).toBe(1);
    });

    it("dismisses the panel on a press outside it, keeps it on a press inside", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;

      // jsdom does not populate event.target on dispatch, so pin it directly.
      const pressOn = (el: Element): void => {
        const event = new MouseEvent("mousedown", { bubbles: true });
        Object.defineProperty(event, "target", { value: el });
        ui.handleOutsideMousedown(event);
      };

      pressOn(panel.firstElementChild!);
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBe(panel);

      pressOn(document.body);
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
    });

    // ── metaProvider tests ────────────────────────────────────────────

    it("displays metaProvider rows including zero values", () => {
      manager.registerLayer({
        id: "attr-prov0",
        metaProvider: () => ({ marker: 0, distance: 2, circle: 1 }),
      });

      const item = findItem(ui, "attr-prov0");
      ui.openAttrsPanel(item);
      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );

      expect(rendered).toContainEqual(["marker", "0"]);
      expect(rendered).toContainEqual(["distance", "2"]);
      expect(rendered).toContainEqual(["circle", "1"]);
    });

    it("metaProvider overrides static meta for the same key", () => {
      manager.registerLayer({
        id: "attr-prov1",
        meta: { marker: 5 },
        metaProvider: () => ({ marker: 3 }),
      });

      const item = findItem(ui, "attr-prov1");
      ui.openAttrsPanel(item);
      const rendered = rows(
        item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement,
      );

      expect(rendered).toContainEqual(["marker", "3"]);
      expect(rendered).not.toContainEqual(["marker", "5"]);
    });

    it("refreshes metaProvider rows in place on LAYER_CONTENT_CHANGED", () => {
      let count = 0;
      manager.registerLayer({
        id: "attr-prov2",
        metaProvider: () => ({ marker: count }),
      });

      const item = findItem(ui, "attr-prov2");
      ui.openAttrsPanel(item);

      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      expect(rows(panel)).toContainEqual(["marker", "0"]);

      count = 2;
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-prov2" });

      expect(rows(panel)).toContainEqual(["marker", "2"]);
    });

    it("ignores LAYER_CONTENT_CHANGED for a different layer id", () => {
      manager.registerLayer({
        id: "attr-prov3",
        metaProvider: () => ({ marker: 1 }),
      });

      const item = findItem(ui, "attr-prov3");
      ui.openAttrsPanel(item);

      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      expect(rows(panel)).toContainEqual(["marker", "1"]);

      ui.events.emit("foliplus:layer:content-changed", { id: "other" });

      expect(rows(panel)).toContainEqual(["marker", "1"]);
    });

    it("refreshes metaProvider rows on every LAYER_CONTENT_CHANGED, not just the first", () => {
      let count = 0;
      const provider = vi.fn(() => ({ marker: count }));
      manager.registerLayer({ id: "attr-prov4", metaProvider: provider });

      const item = findItem(ui, "attr-prov4");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;

      expect(rows(panel)).toContainEqual(["marker", "0"]);
      expect(provider).toHaveBeenCalledTimes(1);

      count = 1;
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-prov4" });
      expect(rows(panel)).toContainEqual(["marker", "1"]);

      // The second event must reach the list the first refresh installed.
      count = 2;
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-prov4" });
      expect(rows(panel)).toContainEqual(["marker", "2"]);

      // One listener, one list: no duplicated refresh and no appended <dl>.
      expect(provider).toHaveBeenCalledTimes(3);
      expect(panel.querySelectorAll("dl").length).toBe(1);
    });

    it("rebuilds the built-in rows from live state on every content change", () => {
      manager.registerLayer({
        id: "attr-live-rows",
        metaProvider: () => ({ marker: 1 }),
      });
      const info = manager.layerRegistry.get("attr-live-rows")!;
      const firstUpdated = Date.UTC(2026, 0, 1, 8, 0, 0);
      info.updatedAt = firstUpdated;
      const countSpy = vi.spyOn(manager, "getFeatureCount").mockReturnValue(1);

      const item = findItem(ui, "attr-live-rows");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const rowValue = (label: string): string | undefined =>
        rows(panel).find(([text]) => text === label)?.[1];

      expect(rowValue(ui.translate("attr_feature_count"))).toBe("1");
      expect(rowValue(ui.translate("attr_updated_at"))).toBe(
        formatTimestamp(firstUpdated),
      );

      // A runtime mutation stamps updatedAt, then publishes the content change.
      manager.markLayerUpdated("attr-live-rows");
      countSpy.mockReturnValue(2);
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-live-rows" });
      expect(rowValue(ui.translate("attr_feature_count"))).toBe("2");
      expect(rowValue(ui.translate("attr_updated_at"))).toBe(
        formatTimestamp(info.updatedAt!),
      );

      // A second change keeps following the live values.
      info.updatedAt = Date.UTC(2026, 0, 3, 9, 30, 0);
      countSpy.mockReturnValue(3);
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-live-rows" });
      expect(rowValue(ui.translate("attr_feature_count"))).toBe("3");
      expect(rowValue(ui.translate("attr_updated_at"))).toBe(
        formatTimestamp(info.updatedAt),
      );
      countSpy.mockRestore();
    });

    it("re-reads the geometry type on each content change", () => {
      const pointLeaf = { getLatLng: () => ({ lat: 0, lng: 0 }) };
      const layer: any = { options: {}, eachLayer: (_fn: (l: any) => void) => {} };
      manager.registerLayer({
        id: "attr-live-type",
        layer,
        metaProvider: () => ({ marker: 1 }),
      });
      const info = manager.layerRegistry.get("attr-live-type")!;
      const surface = ui.c.surfaceFor(info);

      const item = findItem(ui, "attr-live-type");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const typeText = (): string | undefined =>
        rows(panel).find(([label]) => label === ui.translate("attr_type"))?.[1];

      expect(typeText()).toBe(ui.translate("type_empty"));

      // One point leaf lands: invalidate is the content-change hook the
      // production funnel calls before publishing.
      layer.eachLayer = (fn: (l: any) => void) => fn(pointLeaf);
      surface.invalidate();
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-live-type" });
      expect(typeText()).toBe(ui.translate("type_point"));

      // And it leaves again: the same rows keep tracking the layer.
      layer.eachLayer = (_fn: (l: any) => void) => {};
      surface.invalidate();
      ui.events.emit("foliplus:layer:content-changed", { id: "attr-live-type" });
      expect(typeText()).toBe(ui.translate("type_empty"));
    });

    it("closeAttrsPanel is a no-op when no panel is open", () => {
      expect(() => ui.closeAttrsPanel(false)).not.toThrow();
      expect(ui.overlayPanel.activeAttrsPanel).toBeNull();
    });

    it("header click closes an open panel", () => {
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      expect(panel).not.toBeNull();

      const header = panel.querySelector(".foliplus-panel-header")!;
      (header as HTMLElement).click();

      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      expect(ui.overlayPanel.activeAttrsPanel).toBeNull();
    });

    it("header click closes the panel without bubbling to the map", () => {
      // A press on the header (or the × inside it) must not also become a map
      // click: closing the panel removes it mid-dispatch, so the click would
      // otherwise keep walking its original path with no live control ancestor
      // and land on the map (the same guarantee as the ⋮ menu — #807).
      const item = findItem(ui, "overlay1");
      ui.openAttrsPanel(item);
      const panel = item.querySelector(".foliplus-layer-attrs-panel") as HTMLElement;
      const bubbled = vi.fn();
      item.addEventListener("click", bubbled);

      const header = panel.querySelector(".foliplus-panel-header") as HTMLElement;
      header.click();

      // The panel still closes…
      expect(item.querySelector(".foliplus-layer-attrs-panel")).toBeNull();
      expect(ui.overlayPanel.activeAttrsPanel).toBeNull();
      // …and the press was swallowed, never reaching the row / map.
      expect(bubbled).not.toHaveBeenCalled();
    });
  });

  it("reopen after close does not trip the duplicate-id guard", () => {
    // A controller is rebuilt per open; each close detaches exactly once,
    // so a second open re-attaches without throwing "duplicate overlay".
    const item = findItem(ui, "overlay1");
    ui.openAttrsPanel(item);
    ui.closeAttrsPanel(true);
    expect(() => ui.openAttrsPanel(item)).not.toThrow();
    expect(item.querySelector(".foliplus-layer-attrs-panel")).not.toBeNull();
    ui.closeAttrsPanel(true);
  });
  it("close detaches the registry entry (no live overlay after close)", () => {
    const item = findItem(ui, "overlay1");
    ui.openAttrsPanel(item);
    // While open, the registry reports the surface as topmost (it owns the
    // outside-press/Escape dispatch).
    const registry = ensureOverlayRegistry(map);
    expect(registry.topmost()).not.toBeNull();
    ui.closeAttrsPanel(true);
    // After close the entry is detached: no overlay owns dispatch, so a fresh
    // open re-attaches without tripping the duplicate-id guard (proved by the
    // reopen test above).
    expect(registry.topmost()).toBeNull();
    expect(ui.overlayPanel.activeAttrsPanel).toBeNull();
  });
  // ─────────────────── more button visibility ───────────────────
});

describe("container layer attrs", () => {
  let manager: any;
  let ui: any;
  afterEach(() => {
    manager?.destroy?.();
    ui?.uiContainer?.remove();
  });

  const makeGroup = (children: unknown[] = []) => {
    const c: any = {
      options: {},
      clearLayers: vi.fn(),
      getBounds: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      getLayers: vi.fn(() => children),
      _layers: {},
    };
    c.eachLayer = vi.fn((fn: (child: unknown) => void) => {
      for (const child of children) fn(child);
    });
    return c;
  };

  it("attrs panel names a container by its child count", () => {
    // The attrs panel for a container layer reports the direct child count
    // with the attr_child_count label (container != null arm in attr.ts).
    const container = makeGroup([{ options: {} }, { options: {} }]);
    const r = initFixture({
      data: [{ id: "grp", name: "Group", role: "overlay", layer: container }],
    });
    manager = r.manager;
    ui = r.ui;
    const item = findItem(ui, "grp");
    ui.openAttrsPanel(item);
    const rows = Array.from(
      item.querySelectorAll<HTMLElement>(".foliplus-form-row"),
    ).map(row => [
      row.querySelector(".foliplus-form-label")?.textContent ?? "",
      row.querySelector(".foliplus-form-control")?.textContent ?? "",
    ]);
    // The type row names the container, the count row names the child count.
    const typeRow = rows.find(([label]) => label === "LayerControl.attr_type");
    const countRow = rows.find(([label]) => label === "LayerControl.attr_child_count");
    expect(typeRow?.[1]).toBe("LayerControl.type_group");
    expect(countRow?.[1]).toBe("2");
  });

  it("attrs panel for a layer with no Leaflet layer falls back to the feature count", () => {
    // A logical layer with no Leaflet representation (layer == null) reaches
    // the attr panel with a null layer: the container ternaries must not
    // dereference it, and the count falls back to getFeatureCount.
    const r = initFixture({
      data: [{ id: "virtual1", name: "Virtual", role: "overlay" }],
    });
    manager = r.manager;
    ui = r.ui;
    const item = findItem(ui, "virtual1");
    expect(() => ui.openAttrsPanel(item)).not.toThrow();
    const rows = Array.from(
      item.querySelectorAll<HTMLElement>(".foliplus-form-row"),
    ).map(row => [
      row.querySelector(".foliplus-form-label")?.textContent ?? "",
      row.querySelector(".foliplus-form-control")?.textContent ?? "",
    ]);
    // No container: the count row keeps the feature-count label.
    const countRow = rows.find(
      ([label]) => label === "LayerControl.attr_feature_count",
    );
    expect(countRow).toBeDefined();
  });
});
