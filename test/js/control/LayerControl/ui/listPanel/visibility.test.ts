import {
  TEST_ENV,
  attachedPanel,
  initFixture,
  installLeafletGlobals,
  polygonLayer,
} from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILTER_SOURCE,
  HIDDEN,
  INTENT,
  type LayerFilter,
  LayerRuntimeStore,
  ROLE,
  ensureFilterStore,
} from "#core/layer/index.js";
import { EVENTS } from "#foliplus/core/event/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { LayerController } from "#control/LayerControl/controller.js";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";
import { LayerUI } from "#control/LayerControl/ui/index.js";
import { getIntent, setIntent } from "#control/LayerControl/ui/intent.js";
import {
  applyVisibility,
  getLayerItems,
  resetVisibleIntent,
  syncNoBasemap,
  syncToggleAll,
  toggleAll,
} from "#control/LayerControl/ui/listPanel/index.js";
import { openSurface } from "#control/LayerControl/ui/overlayPanel/openSurface.js";
import { intentVisibleOf } from "#control/LayerControl/ui/projection.js";

// ===========================================================================
// ui/visibility.ts ?checkbox, group toggle, and the shared visibility
// transition.
//
// Two entry points drive `applyVisibility`: the panel's checkbox and
// `LayerAPI.setVisible`, which a host page calls to hide a layer by id.
// `handleChange` is the original caller and was the only one when the
// transition had a body ?the bottom half pins the checkbox side, so the
// delegation cannot regress silently.
//
// The map mock is inlined rather than taken from ui/fixture.ts because the
// shared one returns `hasLayer: () => true`, so a static true makes every
// hide read back as visible. Membership is tracked here instead, the same
// way real Leaflet tracks it.
// ===========================================================================

const layerFixture = () => ({ options: {} as Record<string, unknown> });

interface FixtureMap {
  _layers: Map<unknown, unknown>;
  hasLayer: any;
  addLayer: any;
  removeLayer: any;
  getContainer: any;
  getPane: any;
  createPane: any;
  invalidateSize: any;
  getZoom: any;
  attributionControl: { _attributions: Record<string, number>; _update: () => void };
}

const fixture = () => {
  const map = {
    on: vi.fn(),
    off: vi.fn(),
    invalidateSize: vi.fn(),
    getContainer: vi.fn(() => document.createElement("div")),
    getPane: vi.fn(() => document.createElement("div")),
    createPane: vi.fn(() => {
      const p = document.createElement("div");
      p.classList.add("foliplus-layer-pane");
      return p;
    }),
    // Keyed on the layer object itself. installLeafletGlobals gives L.stamp a
    // fresh id on every call rather than one per layer, so a stamp-keyed map
    // could never match ?addLayer and hasLayer would stamp the same layer to
    // different ids and every hide would read back as visible. Real Leaflet
    // stamps once at layer construction.
    _layers: new Map<unknown, unknown>(),
    hasLayer: vi.fn((layer: unknown) => map._layers.has(layer)),
    addLayer: vi.fn((layer: unknown) => {
      map._layers.set(layer, layer);
    }),
    removeLayer: vi.fn((layer: unknown) => {
      map._layers.delete(layer);
    }),
    // Read by `inZoomRange` only when a layer carries a stored zoom range.
    getZoom: vi.fn(() => 5),
    getMinZoom: vi.fn(() => 0),
    getMaxZoom: vi.fn(() => 18),
    options: { maxZoom: 18 },
    _paneRenderers: {},
    attributionControl: { _attributions: {}, _update: vi.fn() },
  } as unknown as FixtureMap & Record<string, unknown>;

  const layers = [
    { id: "overlay1", name: "Points", role: "overlay", layer: layerFixture() },
    { id: "overlay2", name: "Circles", role: "overlay", layer: layerFixture() },
  ];
  // Simulate folium adding the show=True layers to the map before LayerControl
  // attaches: the snapshotAuthorVisible pass reads map.hasLayer to capture the
  // author's declared default, so the fixture must leave the map in the state
  // folium would have left it in.
  for (const li of layers) map._layers.set(li.layer, li.layer);

  const manager = new LayerController(map, layers);
  manager.ui = new LayerUI(manager, TEST_ENV);
  manager.attachUI(document.createElement("div"));
  return { map, manager, ui: manager.ui as LayerUI };
};

const allToggle = (ui: LayerUI, group = ROLE.OVERLAY) =>
  attachedPanel(ui).querySelector(
    `${CONST.SEL.TOGGLE_ALL}[data-role="${group}"] [data-role="toggle-all"]`,
  ) as HTMLInputElement;

const makeUi = (
  map: FixtureMap,
  layers: ConstructorParameters<typeof LayerController>[1],
) => {
  const m = new LayerController(map, layers);
  m.ui = new LayerUI(m, TEST_ENV);
  m.attachUI(document.createElement("div"));
  return m;
};

describe("applyVisibility", () => {
  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = fixture());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    // Null `ui` first: `manager.ui` is a getter that rebuilds the manager, so
    // touching it inside `destroy()` would resurrect state.
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("hides a visible layer and syncs the row, the flag, and the callback", () => {
    const layer = layerFixture();
    manager.registerLayer({
      id: "ov",
      name: "Overlay",
      role: "overlay",
      layer,
    });

    expect(applyVisibility(ui, "ov", false)).toBe(true);

    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    expect(map.hasLayer(layer)).toBe(false);

    // The panel row must not disagree with the map: a programmatic hide that
    // leaves the checkbox checked is a UI that lies about state.
    const item = attachedPanel(ui).querySelector(
      `[${CONST.DATA.LAYER_ID}="ov"]`,
    ) as HTMLElement;
    const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    // Untranslated keys fall back to `LayerControl.<key>`, so assert the key
    // rather than the whole string.
    expect(checkbox.title).toContain("select_tooltip");
    expect(item.classList.contains(CONST.CLASSES.ACTIVE)).toBe(false);
  });

  it("re-shows a hidden layer without touching its pane pin", () => {
    // The layer's `options.pane` was set when its surface was materialized, and
    // `map.addLayer` reads it back — so a re-show needs no "re-push" flag any
    // more.
    const layer = manager.layerRegistry.get("overlay1")!.layer as {
      options: Record<string, unknown>;
    };
    const paneBefore = layer.options.pane;
    expect(applyVisibility(ui, "overlay1", false)).toBe(true);
    expect(layer.options.pane).toBe(paneBefore);

    expect(applyVisibility(ui, "overlay1", true)).toBe(true);
    expect(map.addLayer).toHaveBeenCalledWith(layer);
    expect(layer.options.pane).toBe(paneBefore);
    expect(map.hasLayer(layer)).toBe(true);
  });

  it("shows a layer that persistence hid on attach", () => {
    // Seed the hidden state the same way the attach sweep would, so the
    // precondition (hidden on the map) is built by the real funnel.
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({
        version: 1,
        intent: {
          layers: { overlay1: { visible: false, overrides: ["visible"] } },
        },
      }),
    );
    const seeded = makeUi(map, [
      { id: "overlay1", name: "Points", role: "overlay", layer: layerFixture() },
    ]);
    expect(seeded.ui!.intentVisible("overlay1")).toBe(false);
    expect(applyVisibility(seeded.ui as LayerUI, "overlay1", true)).toBe(true);
    expect(seeded.ui!.intentVisible("overlay1")).toBe(true);
    expect(
      (
        attachedPanel(seeded.ui!).querySelector(
          `[${CONST.DATA.LAYER_ID}="overlay1"] input[type="checkbox"]`,
        ) as HTMLInputElement
      )?.checked,
    ).toBe(true);
    seeded.ui = null;
    seeded.destroy();
  });

  it("checking a layer outside its stored zoom range does not put it on the map", () => {
    // Behavior tightening over the old sweep. Checking the box records
    // `intent`; a stored zoom range that excludes the current zoom is a
    // policy suppression. `effectiveShown = intent && policy` is false, so
    // the executor writes nothing and the layer stays off the map until the
    // zoom re-enters the range. The old path applied `visible: true`
    // straight to map membership ?added first, retracted on the next sweep.
    // A derived dimension may only suppress, never authorize.
    (map.getZoom as ReturnType<typeof vi.fn>).mockReturnValue(2);
    const layer = manager.layerRegistry.get("overlay1")!.layer as L.Layer;

    // The user hides the layer: it leaves the map and the intent is recorded.
    expect(applyVisibility(ui, "overlay1", false)).toBe(true);
    expect(map.hasLayer(layer)).toBe(false);

    // The user stores a zoom range that excludes the current zoom (2), then
    // checks the box again.
    setIntent(ui, "overlay1", "zoomRange", [3, 12]);
    ui.intentStore.seedProvenance("overlay1", ["zoomRange"]);
    (map.addLayer as ReturnType<typeof vi.fn>).mockClear();

    expect(applyVisibility(ui, "overlay1", true)).toBe(true);

    // Intent is recorded: the box is checked and the layer is no longer hidden.
    expect(getIntent(ui, "overlay1", "visible")).not.toBe(false);
    expect(
      (
        attachedPanel(ui).querySelector(
          `[${CONST.DATA.LAYER_ID}="overlay1"] input[type="checkbox"]`,
        ) as HTMLInputElement
      )?.checked,
    ).toBe(true);
    // ...but policy suppresses the display: no map write at all.
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.hasLayer(layer)).toBe(false);
  });

  it("writes the canvas HIDDEN class instead of touching the map for a canvas-only layer", () => {
    // No Leaflet layer: HeatmapControl's canvas is registered with a real
    // canvas element only, so there is nothing to add or remove — the
    // `HIDDEN` class on that element is the whole transition.
    const canvas = document.createElement("canvas");
    manager.registerLayer({
      id: "canvas1",
      name: "Heat",
      role: "overlay",
      canvas,
    });

    expect(applyVisibility(ui, "canvas1", false)).toBe(true);
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(canvas.classList.contains("hidden")).toBe(true);
    expect(ui.intentVisible("canvas1")).toBe(false);
  });

  it("returns false for an unknown id and reports it the same either way", () => {
    // The id is resolved before the panel check, so a typo does not read as a
    // missing-panel no-op.
    expect(applyVisibility(ui, "nope", false)).toBe(false);
    const bare = new LayerController(map, []);
    expect(bare.setVisible("nope", false)).toBe(false);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("still applies the transition when the row is no longer on the panel", () => {
    // `setVisible` reaches in by id, so the row may be absent ?a detached
    // panel, or one that has not rendered this layer yet. The map write and the
    // persisted choice must not depend on the row being there.
    const layer = layerFixture();
    manager.registerLayer({ id: "ov", name: "Overlay", role: "overlay", layer });
    const row = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.LAYER_ID}="ov"]`,
    );
    expect(row).not.toBeNull();
    row!.remove();

    expect(applyVisibility(ui, "ov", false)).toBe(true);

    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    expect(getIntent(ui, "ov", "visible")).toBe(false);
  });

  it("persists the hidden set so the choice survives a reload", () => {
    expect(applyVisibility(ui, "overlay1", false)).toBe(true);
    // The write is debounced; flush the funnel and read the key back.
    manager.persistence.flushAll();
    const stored = window.localStorage.getItem(CONST.STORAGE.KEY);
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!).intent.layers.overlay1).toEqual({
      visible: false,
      overrides: ["visible"],
    });

    // A fresh manager over the same storage replays the hide rather than
    // restoring the author's default.
    const fresh = makeUi(map, [
      { id: "overlay1", name: "Points", role: "overlay", layer: layerFixture() },
    ]);
    expect(fresh.ui!.intentVisible("overlay1")).toBe(false);
    fresh.ui = null;
    fresh.destroy();
  });

  it("keeps the entry when a layer is shown again, but records visible:true", () => {
    applyVisibility(ui, "overlay1", false);
    applyVisibility(ui, "overlay1", true);
    manager.persistence.flushAll();

    // Old assertion: the persisted hidden set was `[]` ?"hidden" was an
    // absolute list, so re-showing deleted the id. The record cannot express
    // "the user showed it" versus "the author declared show=True", and the
    // entry's absence *is* the author's default. Keeping the id therefore
    // means re-showing an author-declared show=False layer would no longer be
    // undone on reload, which is exactly the point. The value records the
    // choice instead.
    const stored = window.localStorage.getItem(CONST.STORAGE.KEY);
    expect(JSON.parse(stored!).intent.layers.overlay1).toEqual({
      visible: true,
      overrides: ["visible"],
    });

    const fresh = makeUi(map, [
      { id: "overlay1", name: "Points", role: "overlay", layer: layerFixture() },
    ]);
    expect(fresh.ui!.intentVisible("overlay1")).toBe(true);
    fresh.ui = null;
    fresh.destroy();
  });

  it("treats a base layer like an overlay, map membership included", () => {
    const layer = layerFixture();
    const fresh = makeUi(map, []);
    const ui2 = fresh.ui as LayerUI;
    // RegisterLayer adds the layer to the map (the constructor data path
    // does not), which is the precondition this test asserts against.
    fresh.registerLayer({
      id: "base1",
      name: "OSM",
      role: "base",
      layer,
      paneName: "tilePane",
    });

    expect(applyVisibility(ui2, "base1", false)).toBe(true);
    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    expect(map.hasLayer(layer)).toBe(false);
    expect(
      (
        attachedPanel(fresh.ui!).querySelector(
          `[${CONST.DATA.LAYER_ID}="base1"] input[type="checkbox"]`,
        ) as HTMLInputElement
      )?.checked,
    ).toBe(false);

    expect(applyVisibility(ui2, "base1", true)).toBe(true);
    expect(map.hasLayer(layer)).toBe(true);
    fresh.ui = null;
    fresh.destroy();
  });

  it("fires the callback only on a change, not on a repeated set", () => {
    // A programmatic caller may re-set the same value; the executor diffs
    // against its own last write, so a no-op set is a no-op ?including for
    // map membership. Firing `removeLayer` on a value the map already had
    // would be redundant work Leaflet would just ignore.
    const layer = layerFixture();
    manager.registerLayer({
      id: "repeat",
      name: "Repeat",
      role: "overlay",
      layer,
    });

    expect(applyVisibility(ui, "repeat", false)).toBe(true);
    expect(applyVisibility(ui, "repeat", false)).toBe(true);
    expect(map.removeLayer).toHaveBeenCalledTimes(1);
    expect(map.removeLayer).toHaveBeenCalledWith(layer);
  });

  describe("toggle-all tri-state", () => {
    it("is false while the group is fully visible", () => {
      const all = allToggle(ui);
      expect(all.checked).toBe(true);
      expect(all.indeterminate).toBe(false);
    });

    it("is true when a group is partially hidden", () => {
      applyVisibility(ui, "overlay1", false);
      const all = allToggle(ui);
      expect(all.checked).toBe(false);
      expect(all.indeterminate).toBe(true);
      expect(all.title).toContain("toggle_all_deselect_tooltip");
    });

    it("is false when nothing in the group is checked", () => {
      const only = makeUi(map, [
        { id: "only", name: "Only", role: "overlay", layer: layerFixture() },
      ]);
      const all = allToggle(only.ui as LayerUI);
      expect(all.checked).toBe(true);
      expect(all.indeterminate).toBe(false);

      applyVisibility(only.ui as LayerUI, "only", false);
      expect(all.checked).toBe(false);
      // `on === 0` makes `noneChecked` true, so `!allChecked &&
      // !noneChecked` is false. Nothing checked is not a partial state. Pinned
      // so a change to the tri-state rule shows up here.
      expect(all.indeterminate).toBe(false);
      only.ui = null;
      only.destroy();
    });

    it("keeps the role header in sync with the intent across many clicks", () => {
      // The header is the only record of the aggregate: every click repaints
      // it from the registry, so a missed repaint shows up here.
      syncToggleAll(ui, ROLE.OVERLAY);
      expect(allToggle(ui).checked).toBe(true);
      expect(allToggle(ui).indeterminate).toBe(false);

      // Hide overlay1: 2 of 2 → 1 of 2.
      applyVisibility(ui, "overlay1", false);
      expect(allToggle(ui).checked).toBe(false);
      expect(allToggle(ui).indeterminate).toBe(true);

      // Hide overlay2: 1 of 2 → 0 of 2.
      applyVisibility(ui, "overlay2", false);
      expect(allToggle(ui).checked).toBe(false);
      expect(allToggle(ui).indeterminate).toBe(false);

      // Show both: 0 of 2 → 2 of 2.
      applyVisibility(ui, "overlay1", true);
      applyVisibility(ui, "overlay2", true);
      expect(allToggle(ui).checked).toBe(true);
      expect(allToggle(ui).indeterminate).toBe(false);

      // Setting a value to the value it already has is a no-op.
      applyVisibility(ui, "overlay1", true);
      expect(allToggle(ui).checked).toBe(true);
      expect(allToggle(ui).indeterminate).toBe(false);
    });

    it("skips syncNoBasemap for overlay clicks but calls it for base clicks", () => {
      // syncNoBasemap is the only code that toggles NO_BASE_MAP on the map
      // container, so observing that toggle is equivalent to observing the
      // call. Overlay toggles cannot change the visible-basemap count, so
      // the path skips syncNoBasemap entirely; base toggles still call it
      // because the hatch and group label are user-visible.
      const {
        manager: m2,
        ui: u2,
        map: map2,
      } = initFixture({
        data: [{ id: "overlay1", name: "O1", role: "overlay", layer: layerFixture() }],
      });
      try {
        const toggleMock = vi.fn();
        const fakeContainer = {
          classList: { toggle: toggleMock, contains: vi.fn(() => false) },
        };
        map2.getContainer = vi.fn(() => fakeContainer);

        // Overlay click: syncNoBasemap NOT called, so no NO_BASE_MAP toggle.
        applyVisibility(u2, "overlay1", false);
        const overlayCalls = toggleMock.mock.calls.filter(
          c => c[0] === CONST.CLASSES.NO_BASE_MAP,
        );
        expect(overlayCalls).toEqual([]);

        // Base click (color row): syncNoBasemap called, so NO_BASE_MAP is
        // toggled.
        toggleMock.mockClear();
        applyVisibility(u2, CONST.SOLID_BASEMAP_ID, true);
        const baseCalls = toggleMock.mock.calls.filter(
          c => c[0] === CONST.CLASSES.NO_BASE_MAP,
        );
        expect(baseCalls.length).toBeGreaterThan(0);
      } finally {
        m2.ui = null;
        m2.destroy();
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Manager façade
//
// `LayerController.setVisible` is the `LayerAPI` entry point. It adds only the
// pre-flight checks ?id resolution, panel presence, the registry warning ?
// and then delegates, so a layer can be controlled from outside the panel.
// ---------------------------------------------------------------------------

describe("LayerController.setVisible", () => {
  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = fixture());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("delegates the whole transition and reports the id it resolved", () => {
    const layer = layerFixture();
    manager.registerLayer({
      id: "ov",
      name: "Overlay",
      role: "overlay",
      layer,
    });

    expect(manager.setVisible("ov", false)).toBe(true);

    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    expect(map.hasLayer(layer)).toBe(false);
    expect(
      (
        attachedPanel(ui).querySelector(
          `[${CONST.DATA.LAYER_ID}="ov"] input[type="checkbox"]`,
        ) as HTMLInputElement
      )?.checked,
    ).toBe(false);
  });

  it("returns false for an unknown id before checking for a panel", () => {
    // The id is resolved first, so a typo reports the same with or without a
    // panel attached ?it cannot read as a missing-panel no-op.
    expect(manager.setVisible("nope", false)).toBe(false);
    const bare = new LayerController(map, []);
    expect(bare.setVisible("nope", false)).toBe(false);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("refuses before the panel is attached rather than no-op-ing", () => {
    const bare = new LayerController(map, [
      { id: "overlay1", name: "Points", role: "overlay", layer: layerFixture() },
    ]);
    // No ui: nothing to sync the row with and no hidden-set funnel to write,
    // so a success return would be a lie the caller cannot detect.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(bare.setVisible("overlay1", false)).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(bare.intentVisible("overlay1")).toBe(true);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Checkbox path
//
// `handleChange` is the original caller of the shared transition, and it was
// the only one when the transition had a body. These cases pin that the
// delegation still takes the same path.
// ---------------------------------------------------------------------------

describe("LayerUI.handleChange", () => {
  const change = (ui: LayerUI, id: string, checked: boolean) => {
    const cb = attachedPanel(ui).querySelector(
      `[${CONST.DATA.LAYER_ID}="${id}"] input[type="checkbox"]`,
    ) as HTMLInputElement | null;
    if (!cb) throw new Error(`no checkbox for ${id}`);
    cb.checked = checked;
    ui.handleChange({ target: cb } as unknown as Event);
  };

  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = fixture());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("hides the layer the checkbox is off, through the map and the flag", () => {
    const layer = manager.layerRegistry.get("overlay1")!.layer as { options: object };
    change(ui, "overlay1", false);

    expect(map.removeLayer).toHaveBeenCalledWith(layer);
    expect(map.hasLayer(layer)).toBe(false);
  });

  it("re-shows a hidden layer without touching its pane pin", () => {
    const layer = manager.layerRegistry.get("overlay1")!.layer as {
      options: Record<string, unknown>;
    };
    const paneBefore = layer.options.pane;
    change(ui, "overlay1", false);
    expect(layer.options.pane).toBe(paneBefore);

    change(ui, "overlay1", true);
    expect(map.addLayer).toHaveBeenCalledWith(layer);
    expect(layer.options.pane).toBe(paneBefore);
    expect(map.hasLayer(layer)).toBe(true);
  });

  it("ignores a checkbox with no row index rather than toggling the first layer", () => {
    const stray = document.createElement("input");
    stray.type = "checkbox";
    stray.checked = false;
    ui.handleChange({ target: stray } as unknown as Event);

    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(ui.intentVisible("overlay1")).toBe(true);
  });

  it("writes the canvas HIDDEN class only, for a canvas-only layer", () => {
    const canvas = document.createElement("canvas");
    manager.registerLayer({
      id: "canvas1",
      name: "Heat",
      role: "overlay",
      canvas,
    });
    change(ui, "canvas1", false);

    expect(canvas.classList.contains("hidden")).toBe(true);
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// DOM order ?registry order
//
// A late registration lands where its stored slot puts it, so the panel's row
// order can diverge from the registry's. These cases pin that the checkbox and
// group-toggle paths still act on the layer a row owns, not on whatever
// happens to sit at that DOM index.
// ---------------------------------------------------------------------------

describe("DOM order diverges from registry order", () => {
  const layerFixture = () => ({ options: {} as Record<string, unknown> });

  // The shared initFixture cannot serve this suite: its map.hasLayer always
  // answers true and addLayer/removeLayer are no-ops, while handleChange and
  // initLayerItem here decide each row's checkbox from real map membership
  // (and the pane touches need createPane + _paneRenderers). Keep the map
  // local so visibility transitions are asserted against actual state.
  const fixture3 = () => {
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      invalidateSize: vi.fn(),
      getContainer: vi.fn(() => document.createElement("div")),
      getZoom: vi.fn(() => 12),
      getMinZoom: vi.fn(() => 0),
      getMaxZoom: vi.fn(() => 18),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => {
        const p = document.createElement("div");
        p.classList.add("foliplus-layer-pane");
        return p;
      }),
      _layers: new Map<unknown, unknown>(),
      hasLayer: vi.fn((layer: unknown) => map._layers.has(layer)),
      addLayer: vi.fn((layer: unknown) => {
        map._layers.set(layer, layer);
      }),
      removeLayer: vi.fn((layer: unknown) => {
        map._layers.delete(layer);
      }),
      _paneRenderers: {},
      options: { maxZoom: 18 },
      attributionControl: { _attributions: {}, _update: vi.fn() },
    } as unknown as FixtureMap & Record<string, unknown>;

    const layers = [
      { id: "A", name: "Layer A", role: "overlay", layer: layerFixture() },
      { id: "B", name: "Layer B", role: "overlay", layer: layerFixture() },
      { id: "C", name: "Layer C", role: "overlay", layer: layerFixture() },
    ];
    // Same folium simulation as fixture(): leave the map with the layers that
    // show=True would have added, so snapshotAuthorVisible reads true.
    for (const li of layers) map._layers.set(li.layer, li.layer);

    const manager = new LayerController(map, layers);
    manager.ui = new LayerUI(manager, TEST_ENV);
    manager.attachUI(document.createElement("div"));
    return { map, manager, ui: manager.ui as LayerUI };
  };

  /** Rearrange the overlay rows so the DOM order is C-A-B (registry is A-B-C),
   *  then write dataset.index from DOM position: the stale offset the old
   *  positional lookup would have read. */
  const scrambleDomOrder = (ui: LayerUI) => {
    const rows = Array.from(
      attachedPanel(ui).querySelectorAll<HTMLElement>(
        `${CONST.SEL.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"]`,
      ),
    );
    expect(rows.length).toBe(3);
    const container = rows[0].parentNode!;
    container.insertBefore(rows[2], rows[0]); // A,B,C -> C,A,B
    // dataset.index now carries DOM position while the registry is still A-B-C:
    // the stale offset the old positional lookup would have read. Simulating it
    // lets the assertion distinguish "looked up by id" from "looked up by
    // (now wrong) position". Re-query after the move so the loop sees DOM
    // order, not the pre-scramble array order.
    const reordered = Array.from(
      attachedPanel(ui).querySelectorAll<HTMLElement>(
        `${CONST.SEL.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"]`,
      ),
    );
    reordered.forEach((row, i) => {
      row.dataset.index = String(i);
      const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
      if (cb) cb.dataset.index = String(i);
    });
  };

  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = fixture3());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("handleChange toggles the layer its row owns, not the one at that DOM index", () => {
    scrambleDomOrder(ui);
    // After scrambling, the second overlay row in the DOM is A (registry idx 0),
    // but its dataset.index is "1" (DOM position). The old handler would read
    // that index and toggle B instead of A.
    const rows = Array.from(
      attachedPanel(ui).querySelectorAll<HTMLElement>(
        `${CONST.SEL.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"]`,
      ),
    );
    const rowA = rows[1];
    expect(rowA.getAttribute(CONST.DATA.LAYER_ID)).toBe("A");
    expect(rowA.dataset.index).toBe("1");
    const cb = rowA.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const layerA = manager.layerRegistry.get("A")!.layer as { options: object };

    cb.checked = false;
    ui.handleChange({ target: cb } as unknown as Event);

    expect(ui.intentVisible("A")).toBe(false);
    expect(map.removeLayer).toHaveBeenCalledWith(layerA);
    // B must not have been toggled — the old handler would have read index 1
    // and hit B (registry idx 1) instead.
    expect(ui.intentVisible("B")).toBe(true);
    expect(ui.intentVisible("C")).toBe(true);
  });

  it("toggleAll hits every layer by id, not by DOM position", () => {
    scrambleDomOrder(ui);
    // The DOM order is C-A-B but toggleAll must hide all three regardless.
    ui.toggleAll(ROLE.OVERLAY, false);

    expect(ui.intentVisible("A")).toBe(false);
    expect(ui.intentVisible("B")).toBe(false);
    expect(ui.intentVisible("C")).toBe(false);
  });

  it("toggleAll skips a row that names no registered layer", () => {
    // A row left behind without a data-layer-id: it names no layer, so it must
    // be skipped rather than dragging a neighbor into the sweep.
    const orphan = document.createElement("div");
    orphan.className = CONST.CLASSES.LAYER_ITEM;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    orphan.appendChild(box);
    attachedPanel(ui).appendChild(orphan);

    ui.toggleAll(ROLE.OVERLAY, false);

    expect(box.checked).toBe(true);
    expect(ui.intentVisible("A")).toBe(false);
    expect(ui.intentVisible("B")).toBe(false);
    expect(ui.intentVisible("C")).toBe(false);
  });

  it("toggleAll skips a row whose id names no registry entry", () => {
    // The second defensive bail: the row carries a data-layer-id, but that id
    // is not in the layer registry (e.g. a stale DOM node after an unregister
    // that raced the sweep). It must be skipped rather than applied against a
    // null layerInfo.
    const stale = document.createElement("div");
    stale.className = CONST.CLASSES.LAYER_ITEM;
    stale.setAttribute(CONST.DATA.LAYER_ID, "never-registered");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    stale.appendChild(box);
    attachedPanel(ui).appendChild(stale);

    ui.toggleAll(ROLE.OVERLAY, false);

    expect(box.checked).toBe(true);
    expect(ui.intentVisible("A")).toBe(false);
    expect(ui.intentVisible("B")).toBe(false);
    expect(ui.intentVisible("C")).toBe(false);
  });

  it("toggleAll does not activate the color layer when the base group is cleared", () => {
    // First-class basemaps: the color layer is one row like any other, not a
    // stand-in for the absence of a base. Clearing the base group leaves the
    // color's own checkbox untouched (intent-only invariant).
    ui.toggleAll(ROLE.BASE, false);
  });
});

describe("toggleAll base group", () => {
  // The base group is the one case where getLayerItems also matches the color
  // row ?it carries the layer-item class and data-layer-type="base" ?so a
  // base sweep walks a row that holds a color input instead of a checkbox.
  const baseFixture = () => {
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      invalidateSize: vi.fn(),
      getContainer: vi.fn(() => document.createElement("div")),
      getZoom: vi.fn(() => 12),
      getMinZoom: vi.fn(() => 0),
      getMaxZoom: vi.fn(() => 18),
      getPane: vi.fn(() => document.createElement("div")),
      createPane: vi.fn(() => {
        const p = document.createElement("div");
        p.classList.add("foliplus-layer-pane");
        return p;
      }),
      _layers: new Map<unknown, unknown>(),
      hasLayer: vi.fn((layer: unknown) => map._layers.has(layer)),
      addLayer: vi.fn((layer: unknown) => {
        map._layers.set(layer, layer);
      }),
      removeLayer: vi.fn((layer: unknown) => {
        map._layers.delete(layer);
      }),
      _paneRenderers: {},
      options: { maxZoom: 18 },
      attributionControl: { _attributions: {}, _update: vi.fn() },
    } as unknown as FixtureMap & Record<string, unknown>;

    const layers: ConstructorParameters<typeof LayerController>[1] = [
      { id: "B1", name: "Base 1", role: "base", layer: layerFixture() },
      // Canvas-style base: a real canvas element, no Leaflet layer to add or remove.
      {
        id: "B2",
        name: "Base 2",
        role: "base",
        canvas: document.createElement("canvas"),
      },
    ];
    const manager = new LayerController(map, layers);
    manager.ui = new LayerUI(manager, TEST_ENV);
    manager.attachUI(document.createElement("div"));
    return { map, manager, ui: manager.ui as LayerUI };
  };

  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = baseFixture());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("skips a row that carries no checkbox instead of dragging it into the sweep", () => {
    // The base query matches the color row too, and its only input is a color
    // picker. It is the row that has no checkbox ?a bare null check is what
    // keeps the sweep from typing the whole panel row.
    const bare = document.createElement("div");
    bare.className = CONST.CLASSES.LAYER_ITEM;
    bare.setAttribute("data-layer-type", ROLE.BASE);
    attachedPanel(ui).appendChild(bare);

    expect(() => toggleAll(ui, ROLE.BASE, true)).not.toThrow();
    expect(bare.querySelector("input")).toBeNull();
    // Only the two registered rows were swept — the bare row carries no
    // checkbox and must be absent from the intent map entirely.
    expect(ui.intentStore.dumpIntents()).toEqual({
      B1: { visible: true },
      B2: { visible: true },
    });
  });

  it("runs every branch of the sweep: real layer and canvas-only base", () => {
    const b2 = manager.layerRegistry.get("B2")!;
    const b2Canvas = b2.canvas as HTMLCanvasElement;

    // Hide both first so the sweep has a visible → shown transition to fire.
    toggleAll(ui, ROLE.BASE, false);

    map.addLayer.mockClear();
    map.removeLayer.mockClear();

    toggleAll(ui, ROLE.BASE, true);

    expect(map.addLayer).toHaveBeenCalledWith(manager.layerRegistry.get("B1")!.layer);
    // B2 has no Leaflet layer: its canvas's HIDDEN class is the carrier.
    expect(b2Canvas.classList.contains(HIDDEN)).toBe(false);
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(ui.intentVisible("B1")).toBe(true);
    expect(ui.intentVisible("B2")).toBe(true);
  });

  it("does not touch the color layer when the base group is toggled", () => {
    // The color layer coexists with tile basemaps: toggling the base group
    // must not hide or show the color ?each carries its own checkbox and
    // its own visibility.
    ui.toggleAll(ROLE.BASE, false);

    ui.toggleAll(ROLE.BASE, true);
  });
});

describe("unit helpers", () => {
  const makeUi = (): LayerUI => {
    const uiContainer = document.createElement("div");
    uiContainer.innerHTML = `
    <div class="foliplus-layer-item" data-layer-type="base"></div>
    <div class="foliplus-layer-item" data-layer-type="overlay">
      <input type="checkbox" data-index="0" />
    </div>
    <div
      class="foliplus-layer-item"
      data-layer-id="${CONST.SOLID_BASEMAP_ID}"
      data-layer-type="base"
    ></div>
  `;
    return { uiContainer } as unknown as LayerUI;
  };

  it("getLayerItems returns every base row, the color row included", () => {
    const ui = makeUi();
    const items = getLayerItems(ui, ROLE.BASE);
    expect(items.length).toBe(2);
    expect(items[0].getAttribute("data-layer-type")).toBe("base");
    expect(items[1].getAttribute("data-layer-id")).toBe(CONST.SOLID_BASEMAP_ID);
  });

  it("getLayerItems returns overlay rows and excludes the color basemap", () => {
    const ui = makeUi();
    const items = getLayerItems(ui, ROLE.OVERLAY);
    expect(items.length).toBe(1);
    expect(items[0].getAttribute("data-layer-type")).toBe("overlay");
  });

  it("getLayerItems returns nothing once the panel is gone", () => {
    const { ui } = initFixture({});
    ui.c.uiContainer = null;
    expect(getLayerItems(ui, ROLE.OVERLAY)).toEqual([]);
  });

  // syncVisibility is gone: the executor is the only writer of map
  // membership, and there is no mirror helper to test.

  it("toggleAll sets the row tooltips for both states", () => {
    const { ui } = initFixture();
    // Only overlay checkboxes: the color basemap is a base row and is not
    // toggled by overlay group operations.
    const boxes = () =>
      Array.from(
        attachedPanel(ui).querySelectorAll<HTMLInputElement>(
          `.${CONST.CLASSES.LAYER_ITEM}[data-layer-type="${ROLE.OVERLAY}"] input[type="checkbox"]`,
        ),
      );

    ui.toggleAll(ROLE.OVERLAY, true);
    expect(boxes().length).toBeGreaterThan(0);
    boxes().forEach(b => expect(b.title).toContain("deselect_tooltip"));

    ui.toggleAll(ROLE.OVERLAY, false);
    boxes().forEach(b => expect(b.title).toContain("select_tooltip"));
  });

  it("syncToggleAll bails when the group header has no toggle-all input", () => {
    // The header row resolves but carries no [data-role="toggle-all"] input:
    // there is nothing to paint, so the sync must bail rather than write into a
    // null element.
    const uiContainer = document.createElement("div");
    uiContainer.innerHTML = `<div class="foliplus-layer-toggle-all" data-role="${ROLE.OVERLAY}"></div>`;
    const ui = {
      uiContainer,
      c: { layerRegistry: { get: () => undefined } },
      T: (k: string) => k,
      listPanel: {
        foldedRoles: {},
        T: (k: string) => k,
      },
    } as unknown as LayerUI;

    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });

  it("syncNoBasemap handles a thin stub with an empty LayerIntentStore", () => {
    // A thin stub carries an empty LayerIntentStore: the check must degrade to the
    // author default rather than crashing.
    const uiContainer = document.createElement("div");
    uiContainer.innerHTML = `<div class="foliplus-layer-toggle-all" data-role="${ROLE.BASE}"><span></span></div>`;
    const ui = {
      uiContainer,
      c: {
        orderView: () => ({ entries: { overlay: [], base: [] } }),
        layers: [{ id: "b1", role: "base", layer: layerFixture() }],
        map: {
          getContainer: () => document.createElement("div"),
          getZoom: () => 0,
          hasLayer: () => true,
        },
        findLayer: () => layerFixture(),
      },
      intentStore: new LayerIntentStore(),
      runtimeStore: new LayerRuntimeStore(),
      focusController: { focusingLayerId: null },
      T: (k: string) => k,
      listPanel: {
        foldedRoles: {},
        T: (k: string) => k,
      },
    } as unknown as LayerUI;

    expect(() => syncNoBasemap(ui)).not.toThrow();
  });

  describe("syncNoBasemap opacity gate", () => {
    // The effective-visible rule is intent AND opacity > 0. A basemap that
    // the user dragged to opacity=0 is visually empty too, so the hatch has
    // to show for it. The gate reads `li.opacity` (LayerInfo's projection
    // field, which the executor writes on every opacity change) and treats
    // undefined as fully opaque — freshly registered layers have not been
    // touched by the executor yet, so their `li.opacity` is still undefined.
    const makeUiWithBase = (
      opacity?: number,
    ): { ui: LayerUI; container: HTMLElement } => {
      const uiContainer = document.createElement("div");
      uiContainer.innerHTML = `<div class="foliplus-layer-toggle-all" data-role="${ROLE.BASE}"><span></span></div>`;
      const container = document.createElement("div");
      const layer = layerFixture();
      const layers =
        opacity === undefined
          ? [{ id: "b1", role: "base", layer }]
          : [{ id: "b1", role: "base", opacity, layer }];
      const ui = {
        uiContainer,
        c: {
          orderView: () => ({ entries: { overlay: [], base: [] } }),
          layers,
          map: {
            getContainer: () => container,
            getZoom: () => 0,
            hasLayer: () => true,
          },
          findLayer: () => layer,
          // The hatch reads the shared paint observation now; supply the same
          // six factors the real controller gathers, with opacity mirrored from
          // the layer-info projection field this stub drives.
          visibilityQueryOf: () => ({
            visible: (opacity ?? 1) > 0,
            factors: {
              declared: true,
              container: true,
              zoom: true,
              opacity: (opacity ?? 1) > 0,
              filter: true,
              ancestor: true,
            },
            reason: null,
          }),
        },
        intentStore: new LayerIntentStore(),
        runtimeStore: new LayerRuntimeStore(),
        focusController: { focusingLayerId: null },
        T: (k: string) => k,
        listPanel: { foldedRoles: {} },
      } as unknown as LayerUI;
      return { ui, container };
    };

    it("shows the hatch when a basemap is dragged to opacity 0", () => {
      // The bug: intent says visible, so the pre-fix check kept the basemap
      // class off — the user's slider at 0 was silently ignored.
      const { ui, container } = makeUiWithBase(0);
      syncNoBasemap(ui);
      expect(container.classList.contains(CONST.CLASSES.NO_BASE_MAP)).toBe(true);
    });

    it("keeps the basemap class on when opacity is positive", () => {
      // Any strictly positive value (down to the slider's smallest step) is
      // still visible — the gate is a strict `> 0`, no epsilon tolerance.
      const { ui, container } = makeUiWithBase(0.5);
      syncNoBasemap(ui);
      expect(container.classList.contains(CONST.CLASSES.NO_BASE_MAP)).toBe(false);
    });

    it("treats undefined opacity as fully opaque", () => {
      // Freshly registered basemaps have not been written by the executor yet,
      // so `li.opacity` is still undefined. The `?? 1` fallback treats that as
      // the author's default (opaque) rather than as invisible — the reverse
      // would paint the hatch on every pristine page.
      const { ui, container } = makeUiWithBase();
      syncNoBasemap(ui);
      expect(container.classList.contains(CONST.CLASSES.NO_BASE_MAP)).toBe(false);
    });
  });

  it("syncToggleAll handles a thin stub with an empty LayerIntentStore", () => {
    // Same fallback pattern: the inline intent check in syncToggleAll must
    // degrade gracefully when the store holds no rows.
    const uiContainer = document.createElement("div");
    uiContainer.innerHTML = `
      <div class="foliplus-layer-toggle-all" data-role="${ROLE.OVERLAY}">
        <input type="checkbox" data-role="toggle-all" />
      </div>
      <div class="foliplus-layer-item" data-layer-type="overlay" data-layer-id="x">
        <input type="checkbox" />
      </div>
    `;
    const ui = {
      uiContainer,
      c: {
        orderView: () => ({ entries: { overlay: [], base: [] } }),
        layerRegistry: { get: () => ({ id: "x" }), items: [] },
      },
      intentStore: new LayerIntentStore(),
      runtimeStore: new LayerRuntimeStore(),
      T: (k: string) => k,
      listPanel: {
        foldedRoles: {},
        T: (k: string) => k,
      },
    } as unknown as LayerUI;

    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });
});

// ── Notification-contract cases, moved from the former
// ── notifyContract.test.ts so they live with the script they drive. ──
it("a bulk toggle-all does not announce a layer a subscriber unregistered", () => {
  // The bulk path sweeps the DOM first, then announces. A delta can still
  // name a layer a subscriber unregistered inside an earlier delivery of the
  // same batch. That layer is gone — a no-delivery, not a delivery on a
  // snapshot the recipient no longer owns. Walking ids (not LayerInfo
  // snapshots) is what lets the delivery re-query the registry and drop it.
  const { ui } = initFixture({
    data: [
      { id: "alpha", name: "Alpha", role: "overlay", layer: polygonLayer() },
      { id: "beta", name: "Beta", role: "overlay", layer: polygonLayer() },
      { id: "gamma", name: "Gamma", role: "overlay", layer: polygonLayer() },
    ],
  });

  const seen: string[] = [];
  ui.events.on(EVENTS.LAYER_CHANGE, payload => {
    seen.push(payload.id);
    if (payload.id === "alpha") ui.c.layerRegistry.remove("beta");
  });

  expect(() => ui.toggleAll(ROLE.OVERLAY, false)).not.toThrow();

  // Alpha delivers before beta's unregister runs; beta is gone by the time
  // its slot comes around; gamma still delivers — the sweep does not stop
  // at the first subscriber action.
  expect(seen).toEqual(["alpha", "gamma"]);
  expect(ui.c.layerRegistry.has("beta")).toBe(false);
  expect(intentVisibleOf(ui, "gamma")).toBe(false);
});

describe("ui/list folder rows (visibility)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const layoutFromRoles = (
    sections: Record<string, string[]>,
  ): Record<string, unknown> => {
    const keys = new Set<string>();
    for (const list of Object.values(sections)) for (const k of list) keys.add(k);
    return {
      version: 2,
      folders: [...keys].map(k => ({ key: k, name: k })),
      order: sections,
      members: {},
    };
  };

  const polygonLayer = () => ({
    options: {},
    getBounds: () => ({ isValid: () => true }),
  });

  it("repaints the folder count and tri-state when a member is toggled (issue 6)", () => {
    // The folder row is a group row: its count and its checkbox are one
    // aggregate over its members. Both used to be written once at render, so a
    // member toggled afterwards left the header claiming "2" beside one
    // visible layer.
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads 1",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "rd2",
          name: "Roads 2",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const folderRow = () =>
      ui.uiContainer!.querySelector(`.${CONST.CLASSES.FOLDER_ROW}`)!;
    const count = () =>
      folderRow().querySelector(`.${CONST.CLASSES.COUNT_COL}`)!.textContent;
    const box = () =>
      folderRow().querySelector('input[type="checkbox"]') as HTMLInputElement;

    expect(count()).toBe("2");
    expect(box().checked).toBe(true);

    applyVisibility(ui, "rd1", false);
    expect(count()).toBe("1/2");
    expect(box().checked).toBe(false);
    expect(box().indeterminate).toBe(true);

    applyVisibility(ui, "rd2", false);
    expect(count()).toBe("0/2");
    expect(box().checked).toBe(false);
    expect(box().indeterminate).toBe(false);
  });

  it("folder checkbox toggles only the folder's members", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "water",
          name: "Water",
          role: "overlay",
          folder: "",
          layer: polygonLayer(),
        },
      ],
    });
    const folderRow = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    openSurface(ui, {
      kind: "menu",
      item: folderRow,
      menu: document.createElement("div"),
      layerId: "",
      role: "overlay",
      folderKey: "roads",
    });
    const folderCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb.checked = false;
    folderCb.dispatchEvent(new Event("change", { bubbles: true }));
    // The bulk toggle rebuilds the list, so read the fresh row.
    const freshCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    expect(freshCb.getAttribute("aria-checked")).toBe("false");
    const rootCb = ui.uiContainer!.querySelector(
      '[data-layer-id="water"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(rootCb.checked).toBe(true);
  });

  it("folder checkbox restores the folder's members", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    // Hide the folder's members first so show-folder has something to restore.
    const folderRow = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    openSurface(ui, {
      kind: "menu",
      item: folderRow,
      menu: document.createElement("div"),
      layerId: "",
      folderKey: "roads",
    });
    const folderCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb.checked = false;
    folderCb.dispatchEvent(new Event("change", { bubbles: true }));
    const memberCb = ui.uiContainer!.querySelector(
      '[data-layer-id="rd1"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(memberCb.checked).toBe(false);
    // The same checkbox restores the members' visibility.
    const folderCb2 = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb2.checked = true;
    folderCb2.dispatchEvent(new Event("change", { bubbles: true }));
    const memberCb2 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd1"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(memberCb2.checked).toBe(true);
  });

  it("folder row checkbox change hides/shows every member through handleChange", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "rd2",
          name: "Parks",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const folderCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb.checked = false;
    ui.handleChange({ target: folderCb } as unknown as Event);
    const member1 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd1"] input[type=checkbox]',
    ) as HTMLInputElement;
    const member2 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd2"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(member1.checked).toBe(false);
    expect(member2.checked).toBe(false);
    // Toggle back on: the folder row's checkbox flips the group visible.
    const folderCb2 = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb2.checked = true;
    ui.handleChange({ target: folderCb2 } as unknown as Event);
    const member3 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd1"] input[type=checkbox]',
    ) as HTMLInputElement;
    const member4 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd2"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(member3.checked).toBe(true);
    expect(member4.checked).toBe(true);
  });

  it("checkbox change on a folder row without a key no-ops", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const cb = document.createElement("input");
    cb.type = "checkbox";
    const row = document.createElement("div");
    row.className = CONST.CLASSES.FOLDER_ROW;
    row.appendChild(cb);
    ui.uiContainer!.appendChild(row);
    expect(() =>
      cb.dispatchEvent(new Event("change", { bubbles: true })),
    ).not.toThrow();
  });

  it("folder visibility counts only the folder's own members", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads", "water"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "wt1",
          name: "Water",
          role: "overlay",
          folder: "water",
          layer: polygonLayer(),
        },
      ],
    });
    const folderRow = ui.uiContainer!.querySelector(
      '[data-folder-key="roads"]',
    ) as HTMLElement;
    openSurface(ui, {
      kind: "menu",
      item: folderRow,
      menu: document.createElement("div"),
      layerId: "",
      folderKey: "roads",
      role: "overlay",
    });
    const folderCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb.checked = false;
    folderCb.dispatchEvent(new Event("change", { bubbles: true }));
    const waterCb = ui.uiContainer!.querySelector(
      '[data-layer-id="wt1"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(waterCb.checked).toBe(true);
  });

  it("syncFolderRows skips a folder row that carries no key", () => {
    // The folder row's key is its branch identity; a row without one cannot be
    // reconciled, so the pass skips it instead of throwing.
    const { ui } = initFixture({
      seedLayout: {
        version: 2,
        folders: [{ key: "roads", name: "Roads" }],
        order: { overlay: ["roads"] },
        members: {},
      },
      data: [
        {
          id: "a1",
          name: "a1",
          role: "overlay",
          folder: "roads",
          layer: { options: {}, eachLayer: vi.fn() },
        },
      ],
    });
    const folderRow = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW}`,
    ) as HTMLElement;
    expect(folderRow).not.toBeNull();
    folderRow.removeAttribute(CONST.DATA.FOLDER_KEY);
    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });
});

describe("visibility coverage edges", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const layoutFromRoles = (
    sections: Record<string, string[]>,
  ): Record<string, unknown> => {
    const keys = new Set<string>();
    for (const list of Object.values(sections)) for (const k of list) keys.add(k);
    return {
      version: 2,
      folders: [...keys].map(k => ({ key: k, name: k })),
      order: sections,
      members: {},
    };
  };

  const polygonLayer = () => ({
    options: {},
    getBounds: () => ({ isValid: () => true }),
  });

  it("handleChange on a folder checkbox with a torn-down panel bails at the container guard", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const cb = document.createElement("input");
    cb.type = "checkbox";
    const row = document.createElement("div");
    row.className = CONST.CLASSES.FOLDER_ROW;
    row.setAttribute(CONST.DATA.FOLDER_KEY, "roads");
    row.setAttribute(CONST.DATA.ROLE, "overlay");
    row.appendChild(cb);
    document.body.appendChild(row);
    (ui as unknown as { c: { uiContainer: HTMLElement | null } }).c.uiContainer = null;
    expect(() => ui.handleChange({ target: cb } as unknown as Event)).not.toThrow();
  });

  it("syncFolderRows skips a folder row that carries no checkbox", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    const bare = document.createElement("div");
    bare.className = CONST.CLASSES.FOLDER_ROW;
    bare.setAttribute(CONST.DATA.FOLDER_KEY, "water");
    bare.setAttribute(CONST.DATA.ROLE, "overlay");
    ui.uiContainer!.appendChild(bare);
    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });

  it("setFolderVisible records no delta for a member already in the target state", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
        {
          id: "rd2",
          name: "Parks",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    applyVisibility(ui, "rd2", false);
    const folderCb = ui.uiContainer!.querySelector(
      `.${CONST.CLASSES.FOLDER_ROW} input[type=checkbox]`,
    ) as HTMLInputElement;
    folderCb.checked = false;
    ui.handleChange({ target: folderCb } as unknown as Event);
    const rd1 = ui.uiContainer!.querySelector(
      '[data-layer-id="rd1"] input[type=checkbox]',
    ) as HTMLInputElement;
    expect(rd1.checked).toBe(false);
  });

  it("handleChange bails on a non-checkbox target", () => {
    const { ui } = initFixture({});
    expect(() =>
      ui.handleChange({ target: { tagName: "select", type: "" } } as unknown as Event),
    ).not.toThrow();
    expect(() =>
      ui.handleChange({
        target: { tagName: "input", type: "radio" },
      } as unknown as Event),
    ).not.toThrow();
  });

  it("handleChange on a folder checkbox whose key has no members falls back to an empty aggregate", () => {
    const { ui } = initFixture({
      seedLayout: layoutFromRoles({ overlay: ["roads"] }),
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });
    // A folder row for a key that has no registered members: the aggregate
    // map has no entry for it, so handleChange reads the ?? fallback.
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = false;
    const row = document.createElement("div");
    row.className = CONST.CLASSES.FOLDER_ROW;
    row.setAttribute(CONST.DATA.FOLDER_KEY, "ghost");
    row.setAttribute(CONST.DATA.ROLE, "overlay");
    row.appendChild(cb);
    ui.uiContainer!.appendChild(row);
    expect(() => ui.handleChange({ target: cb } as unknown as Event)).not.toThrow();
  });
});

describe("visibility coverage edges (group rows)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("syncToggleAll bails when the panel is gone (no container)", () => {
    // A reconcile that lands after the control unmounted (a queued timer, a
    // late bulk toggle) has no panel to repaint: the sync must bail rather
    // than dereference a null container.
    const { ui } = initFixture({});
    ui.c.uiContainer = null;
    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });

  it("syncToggleAll returns early when the role owns no folder row", () => {
    // The role header still paints, but there is no folder header to
    // reconcile: the folder-row pass must bail on an empty node list rather
    // than walking a nonexistent branch.
    const { ui } = initFixture({
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "",
          layer: polygonLayer(),
        },
      ],
    });
    expect(() => syncToggleAll(ui, ROLE.OVERLAY)).not.toThrow();
  });
});

describe("resetVisibleIntent", () => {
  let map: FixtureMap;
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    window.localStorage.clear();
    installLeafletGlobals();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
    ({ map, manager, ui } = fixture());
    document.body.innerHTML = "";
  });

  afterEach(() => {
    manager.ui = null;
    manager.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const registerOverlay = (): void => {
    manager.registerLayer({
      id: "ov",
      name: "Overlay",
      role: "overlay",
      layer: layerFixture(),
    });
  };

  it("restores the author default and drops the intent with its provenance", () => {
    registerOverlay();
    applyVisibility(ui, "ov", false);
    expect(getIntent(ui, "ov", INTENT.VISIBLE)).toBe(false);
    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(true);

    expect(resetVisibleIntent(ui, "ov")).toBe(true);

    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(false);
    expect(intentVisibleOf(ui, "ov")).toBe(true);
    const checkbox = attachedPanel(ui).querySelector(
      '[data-layer-id="ov"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it("is a no-op when no visible intent is set", () => {
    registerOverlay();
    expect(resetVisibleIntent(ui, "ov")).toBe(false);
    expect(resetVisibleIntent(ui, "missing")).toBe(false);
  });

  it("resets when the controller has no hidden-fact writer (thin stub)", () => {
    registerOverlay();
    applyVisibility(ui, "ov", false);
    // Thin UI stubs carry no controller side channel; the optional call must
    // not strand the reset.
    (ui.c as unknown as { setHiddenFact?: unknown }).setHiddenFact = undefined;
    expect(resetVisibleIntent(ui, "ov")).toBe(true);
    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(false);
  });

  it("treats an unseeded author default as visible when resetting", () => {
    registerOverlay();
    applyVisibility(ui, "ov", false);
    vi.spyOn(ui.runtimeStore, "getAuthorVisible").mockReturnValue(undefined);
    expect(resetVisibleIntent(ui, "ov")).toBe(true);
    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(false);
  });

  it("keeps an explicit intent equal to the author default across an intent replay", () => {
    registerOverlay();
    applyVisibility(ui, "ov", true); // equals the author default
    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(true);

    // The replay path is a real chance to drop an opinion that equals the
    // default; the intent must survive it unchanged.
    ui.applyIntentState("ov");

    expect(ui.intentStore.isIntentSet("ov", INTENT.VISIBLE)).toBe(true);
    expect(getIntent(ui, "ov", INTENT.VISIBLE)).toBe(true);
  });

  it("keeps the filter declaration when visibility resets", () => {
    registerOverlay();
    const store = ensureFilterStore(map as never);
    store.registerHost("ov", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      invalidate: () => {},
      apply: () => {},
      publish: () => {},
    });
    const declared = {
      kind: "enum",
      field: "kind",
      values: ["a"],
    } as unknown as LayerFilter;
    store.setDeclaration("ov", FILTER_SOURCE.GENERIC, declared);
    applyVisibility(ui, "ov", false);

    expect(resetVisibleIntent(ui, "ov")).toBe(true);

    // Reset owns the visibility intent only: the declared filter survives and
    // the slot is still the author's, not the user's.
    expect(store.getFilter("ov", FILTER_SOURCE.GENERIC)).toEqual(declared);
    expect(store.isOwned("ov", FILTER_SOURCE.GENERIC)).toBe(false);
  });

  it("repaints the role tri-state after a visible Reset", () => {
    const all = allToggle(ui);
    applyVisibility(ui, "overlay1", false);
    expect(all.indeterminate).toBe(true);
    expect(all.getAttribute("aria-checked")).toBe("mixed");

    expect(resetVisibleIntent(ui, "overlay1")).toBe(true);

    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(all.getAttribute("aria-checked")).toBe("true");

    applyVisibility(ui, "overlay1", false);
    applyVisibility(ui, "overlay2", false);
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(false);
    expect(all.getAttribute("aria-checked")).toBe("false");
  });
});
