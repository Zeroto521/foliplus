import { asDouble } from "#test/fixture.js";
import { attachedPanel, findItem, initFixture } from "./fixture.js";
import { makeOwner } from "./overlayPanel/filter.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUi } from "#control/LayerControl/ui/index.js";
import type { OpenSurface } from "#control/LayerControl/ui/overlayPanel/openSurface.js";
import { closeOverlays } from "#control/LayerControl/ui/teardown.js";

// focusLayer() reaches guardBlocked() through a free import rather than a
// `map.foliplus` reference, so it has to be mocked to flip the block on.
// ensureModes returns a stable object so `setMode` can be asserted against.
const modeMocks = await vi.hoisted(async () => {
  const { createStableModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return createStableModeMocks();
});

vi.mock("#core/lifecycle/mode.js", () => ({
  ensureModes: modeMocks.ensureModes,
  guardBlocked: modeMocks.guardBlocked,
  ModeManager: modeMocks.ModeManager,
}));

/**
 * The six surfaces that compete for the same spot — the three floating panels
 * (attributes / style / filter), the overflow menu, the inline rename input,
 * and the map-wide focus spotlight. The five foliplus surfaces are the
 * `OpenSurface` kinds of `ui/overlayPanel/openSurface.ts` (one state, so a new
 * surface adds a member there and shows up here as a row); `ui/teardown.ts`
 * makes them mutually exclusive with every entry point. Focus counts as an
 * overlay even though it is a map state rather than a floating panel: that
 * asymmetry is what let the attributes panel survive a focus in the first
 * place.
 */
type Surface = "attrs" | "style" | "filter" | "menu" | "rename" | "focus";

// The machine's kind list, mirrored here. The annotation rejects a listed kind
// that is not an OpenSurface member, and the assertion below rejects a union
// member that is not listed, so a new kind cannot silently escape these pairs.
// Focus is the sixth competitor but not an OpenSurface kind (it is a map
// state), so it is appended rather than asserted against the machine.
const MACHINE_SURFACES: readonly OpenSurface["kind"][] = [
  "attrs",
  "filter",
  "menu",
  "rename",
  "style",
];
const _allKindsListed: Exclude<
  OpenSurface["kind"],
  (typeof MACHINE_SURFACES)[number]
> extends never
  ? true
  : never = true;
void _allKindsListed;
const SURFACES: Surface[] = [...MACHINE_SURFACES, "focus"];

const NAME: Record<Surface, string> = {
  attrs: "the attributes panel",
  style: "the style panel",
  filter: "the filter panel",
  menu: "the overflow menu",
  rename: "the rename input",
  focus: "the focus spotlight",
};

/** Each entry point, in terms of the `ui` instance the user drives. */
const OPEN: Record<Surface, (ui: LayerUi, item: HTMLElement) => void> = {
  attrs: (ui, item) => ui.openAttrsPanel(item),
  style: ui => ui.openStylePanel("overlay1"),
  filter: (ui, item) => ui.openFilterPanel(item),
  menu: (ui, item) => ui.openMoreMenu(item),
  rename: ui => ui.renameLayer("overlay1"),
  focus: ui => ui.focusLayer("overlay1"),
};

/** The DOM / state trace each surface leaves behind when it is up. */
const IS_UP: Record<Surface, (ui: LayerUi) => boolean> = {
  attrs: ui =>
    attachedPanel(ui).querySelectorAll(`.${CONST.CLASSES.ATTRS_PANEL}`).length > 0,
  style: ui => ui.overlayPanel.stylePanelLayerId !== null,
  filter: ui => ui.overlayPanel.activeFilterPanel !== null,
  menu: ui => ui.overlayPanel.activeMenu !== null,
  rename: ui => ui.overlayPanel.activeRenameId !== null,
  focus: ui => ui.isFocusing(),
};

describe("LayerUi overlay mutual exclusion", () => {
  let manager: LayerController;
  let ui: LayerUi;
  let map: any;

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
    // clearAllMocks clears call history but keeps implementations, so a
    // blocked-focus case would bleed its mockReturnValue into the next test
    // and mask the guard that test is meant to reach. Restore the default.
    modeMocks.guardBlocked.mockReturnValue(false);
    // The fixture's data layer carries no real leaves, so the style panel
    // would build empty: make the label manager report the field and the
    // capability the panel needs, so `openStylePanel` renders.
    vi.spyOn(manager.label, "collectFields").mockReturnValue([
      { name: "count", isNumeric: true },
    ]);
    const surface = asDouble<{ capabilities: Record<string, unknown> }>(
      manager.surfaceFor(manager.layerRegistry.get("overlay1")!),
    );
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    // The filter panel renders only for a row declaring the capability — the
    // matrix needs a row that can open it like any other surface.
    const owner = makeOwner([10, 20, 30]);
    const entry = manager.layerRegistry.get("overlay1")!;
    entry.filterProvider = owner.filterProvider;
    entry.filterSetter = owner.filterSetter;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  for (const from of SURFACES) {
    for (const to of SURFACES) {
      it(
        from === to
          ? `re-opening ${NAME[to]} replaces it instead of stacking`
          : `opening ${NAME[to]} drops ${NAME[from]}`,
        () => {
          const item = findItem(ui, "overlay1");

          OPEN[from](ui, item);
          expect(IS_UP[from](ui)).toBe(true);

          OPEN[to](ui, item);

          if (from === to) {
            // The most common path: a second open of the same kind must replace
            // the first, not stack on it. The machine holds one record, so the
            // surface is still up and the projection names that one kind.
            expect(IS_UP[to](ui)).toBe(true);
            if (to !== "focus") expect(ui.overlayPanel.surface?.kind).toBe(to);
            return;
          }
          expect(IS_UP[from](ui)).toBe(false);
          expect(IS_UP[to](ui)).toBe(true);
        },
      );
    }
  }

  it("a panel-triggered focus teardown shows no hint", () => {
    // closeOverlays tears focus down through the silent dismissFocus.
    // cancelFocus would flash "Focus cancelled" — a false alarm: the focus
    // was replaced, not dismissed by the user.
    vi.useFakeTimers();

    ui.focusLayer("overlay1");
    expect(ui.isFocusing()).toBe(true);

    const hintSpy = vi.fn();
    map.foliplus.hint.set = hintSpy;

    const item = findItem(ui, "overlay1");
    ui.openAttrsPanel(item);

    expect(ui.isFocusing()).toBe(false);
    expect(hintSpy).not.toHaveBeenCalled();
  });

  it("an opener with nothing focused skips the focus teardown", () => {
    // dismissFocus ends in applyProjectionAll, an O(layers) sweep. It belongs to
    // the paths that had a focus to tear down, not to every open. setMode only
    // runs inside dismissFocus's isFocusing block, so its absence proves the
    // sweep was skipped rather than the mode being left dirty.
    ui.openAttrsPanel(findItem(ui, "overlay1"));

    expect(modeMocks.setMode).not.toHaveBeenCalled();
  });

  it("Escape still announces the focus it cancels", () => {
    // The hint belongs to the one path where a human dismissed the focus on
    // purpose — not to the state cleanup a panel triggers on its way in.
    ui.focusLayer("overlay1");

    const hintSpy = vi.fn();
    map.foliplus.hint.set = hintSpy;

    ui.cancelFocus();

    expect(ui.isFocusing()).toBe(false);
    expect(hintSpy).toHaveBeenCalledWith(
      "LayerControl",
      "",
      expect.stringContaining("focus_cancelled"),
      { duration: expect.any(Number) },
    );
  });

  describe("the map's own popup", () => {
    // A popup has two shapes: `map._popup` (a map-level popup, closed by
    // `closePopup()`) and layer-bound popups — folium's GeoJsonPopup binds onto
    // each sublayer via `parent.bindPopup`, so `closePopup()` alone misses them.
    // A feature-bound popup sat on top of the focus spotlight because no panel
    // opener ever saw it. Both shapes are cleared.
    it("an opener closes the popup the map left open", () => {
      const layerPopup = vi.fn();
      map.eachLayer.mockImplementation((fn: any) =>
        fn({ closePopup: layerPopup }, "layer"),
      );

      ui.openMoreMenu(findItem(ui, "overlay1"));

      expect(map.closePopup).toHaveBeenCalledTimes(1);
      expect(layerPopup).toHaveBeenCalledTimes(1);
    });

    it("focusLayer closes it along with the panels it replaces", () => {
      const layerPopup = vi.fn();
      map.eachLayer.mockImplementation((fn: any) =>
        fn({ closePopup: layerPopup }, "layer"),
      );

      ui.focusLayer("overlay1");

      expect(ui.isFocusing()).toBe(true);
      expect(map.closePopup).toHaveBeenCalledTimes(1);
      expect(layerPopup).toHaveBeenCalledTimes(1);
    });

    it("layers without a popup are skipped", () => {
      // Tile layers and similar carry no popup; the optional call keeps the
      // sweep from throwing on them.
      const layerPopup = vi.fn();
      map.eachLayer.mockImplementation((fn: any) => {
        fn({}, "tile");
        fn({ closePopup: layerPopup }, "geojson");
      });

      ui.openMoreMenu(findItem(ui, "overlay1"));

      expect(layerPopup).toHaveBeenCalledTimes(1);
    });
  });

  describe("the clear point sits behind the entry's guards", () => {
    it("a blocked focus leaves an open panel alone", () => {
      ui.openStylePanel("overlay1");
      expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");

      // Trips focusLayer's guardBlocked before it reaches closeOverlays.
      modeMocks.guardBlocked.mockReturnValue(true);

      ui.focusLayer("overlay1");

      expect(modeMocks.guardBlocked).toHaveBeenCalled();
      expect(ui.isFocusing()).toBe(false);
      expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");
    });

    it("an unfocusable row leaves an open panel alone", () => {
      const item = findItem(ui, "overlay1");
      ui.openStylePanel("overlay1");

      const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
      checkbox.checked = false;

      ui.focusLayer("overlay1");

      expect(ui.isFocusing()).toBe(false);
      expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");
    });

    it("renameLayer with no id leaves an open panel alone", () => {
      ui.openStylePanel("overlay1");
      expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");

      ui.renameLayer("");

      expect(ui.overlayPanel.activeRenameId).toBeNull();
      expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");
    });

    it("openStylePanel with no id leaves an open panel alone", () => {
      ui.openAttrsPanel(findItem(ui, "overlay1"));
      expect(IS_UP.attrs(ui)).toBe(true);

      ui.openStylePanel("");

      expect(ui.overlayPanel.stylePanelLayerId).toBeNull();
      expect(IS_UP.attrs(ui)).toBe(true);
    });

    it("openStylePanel with an unknown id leaves an open panel alone", () => {
      // The row-lookup guard runs before closeOverlays: an id with no row
      // would otherwise clear whatever the user had open and then fail to
      // open anything.
      ui.openAttrsPanel(findItem(ui, "overlay1"));
      expect(IS_UP.attrs(ui)).toBe(true);

      ui.openStylePanel("no-such-layer");

      expect(ui.overlayPanel.stylePanelLayerId).toBeNull();
      expect(IS_UP.attrs(ui)).toBe(true);
    });
  });

  it("renameLayer leaves the cursor in the inline input", () => {
    // closeOverlays' closeMoreMenu(true) parks focus on the row first; the
    // input has to take it back, otherwise the menu-click rename lands on a
    // row instead of an editable field.
    const item = findItem(ui, "overlay1");
    ui.openMoreMenu(item);

    ui.renameLayer("overlay1");

    const input = item.querySelector(
      `.${CONST.CLASSES.RENAME_INPUT}`,
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("a throwing CONTROL_OVERLAY_CLEAR consumer does not block the opener (notification)", () => {
    ui.events.on(EVENTS.CONTROL_OVERLAY_CLEAR, () => {
      throw new Error("overlay boom");
    });

    ui.openStylePanel("overlay1");

    expect(ui.overlayPanel.stylePanelLayerId).toBe("overlay1");
  });

  it("closeOverlays produces CONTROL_OVERLAY_CLEAR through the owner capability", () => {
    const { ui } = initFixture();
    const origins: unknown[] = [];
    ui.events.on(
      EVENTS.CONTROL_OVERLAY_CLEAR,
      (_payload: unknown, meta?: { origin?: unknown }) => origins.push(meta?.origin),
    );

    closeOverlays(ui);

    expect(origins).toEqual([{ kind: "programmatic", via: "self" }]);
  });
});
