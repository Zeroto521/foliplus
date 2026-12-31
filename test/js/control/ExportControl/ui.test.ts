import { asInvalidInput } from "#test/fixture.js";
import { makeProducer } from "./fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { createScopedTranslator } from "#platform/locale.js";
import { BUTTON_CLASS, PANEL_CLASS } from "#ui/index.js";
import * as CONST from "#control/ExportControl/const.js";
import { type CropState, ExportManager } from "#control/ExportControl/manager.js";
import {
  removeCropBox,
  showCropBox,
  showGlobalHint,
} from "#control/ExportControl/ui.js";

// Minimal map mock satisfying ExportManager constructor + ui fn requirements.
function makeMapMock() {
  const container = document.createElement("div");
  // getBoundingClientRect is used by showCropBox to size the default crop box.
  container.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 500,
      height: 400,
      right: 500,
      bottom: 400,
    }) as DOMRect;
  return {
    getContainer: () => container,
    getBounds: () => ({
      getSouth: () => -90,
      getNorth: () => 90,
      getEast: () => 180,
      getWest: () => -180,
    }),
    latLngToContainerPoint: vi.fn(({ lat, lng }) => ({ x: lng, y: lat })),
    containerPointToLatLng: vi.fn(({ x, y }) => ({ lat: y, lng: x })),
    keyboard: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => true) },
    on: vi.fn(),
    off: vi.fn(),
    eachLayer: vi.fn(),
    // The UI functions now reach the map via mgr.map — the mock must carry the
    // foliplus runtime like the real Leaflet map (hints, per-map events/modes).
    foliplus: {
      hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
    },
  };
}

// Build an ExportManager with a real toolbar, ready for showCropBox/removeCropBox.
function makeManager() {
  window.CONFIG = {
    ...window.CONFIG,
    name: "ExportControl",
    timeout: 7500,
    maxPixels: null,
    scale: 2,
    format: "png",
    filename: "map",
    quality: 0.9,
  };
  const map = makeMapMock();
  const manager = new ExportManager(map, makeProducer(map).producer);
  const toolBar = document.createElement("div");
  manager.attachUI(asInvalidInput<HTMLElement>(null), toolBar);
  return manager;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ExportControl ui — extra hint and toolbar paths", () => {
  it("unlock toolbar buttons re-arm, and removeCropBox collapses the control", () => {
    const manager = makeManager();
    const ctrl = document.createElement("div");
    manager.attachUI(ctrl, manager.exportToolBar!);
    showCropBox(manager);
    // The crop box is the only consumer of the dot look: assert the built DOM
    // carries the shared dot tokens plus the local positioning hook.
    const box = manager.mapContainer.querySelector(`.${CONST.CLASSES.EXPORT_BOX}`)!;
    const handle = box.querySelector(`.${CONST.CLASSES.HANDLE}`)!;
    expect(handle.classList.contains(BUTTON_CLASS.DOT)).toBe(true);
    expect(handle.classList.contains(BUTTON_CLASS.DOT_HOLLOW)).toBe(true);
    const center = box.querySelector(`.${CONST.CLASSES.EXPORT_CROP_CENTER}`)!;
    expect(center.classList.contains(BUTTON_CLASS.DOT_SOLID)).toBe(true);
    manager.lockCropBox();
    manager.unlockCropBox();

    const buttons = () => Array.from(manager.exportToolBar!.querySelectorAll("button"));
    // Confirm re-locks from the unlocked state…
    const confirm = buttons().find(b => b.title === manager.translate("btn_confirm"));
    confirm!.click();
    expect(manager.cropState!.isLocked).toBe(true);
    // Cancel from the locked state unlocks again…
    const cancelLocked = buttons().find(
      b => b.title === manager.translate("btn_cancel"),
    );
    cancelLocked!.click();
    expect(manager.cropState!.isLocked).toBe(false);
    // …and cancel from the unlocked state removes the crop box.
    const cancelUnlocked = buttons().find(
      b => b.title === manager.translate("btn_cancel"),
    );
    cancelUnlocked!.click();
    expect(manager.cropState).toBeNull();
    expect(ctrl.classList.contains(PANEL_CLASS.COLLAPSED)).toBe(true);
    expect(manager.map.foliplus.hint.clear).toHaveBeenCalled();
  });

  it("locked toolbar export button starts the export", () => {
    const manager = makeManager();
    const ctrl = document.createElement("div");
    manager.attachUI(ctrl, manager.exportToolBar!);
    showCropBox(manager);
    manager.lockCropBox();
    // The locked toolbar's confirm action is `() => mgr.startExport()`; drive
    // the real button so the onclick body (ui.ts lockCropBox) is exercised.
    const startExport = vi.spyOn(manager, "startExport").mockImplementation(() => {});
    const exportBtn = Array.from(
      manager.exportToolBar!.querySelectorAll("button"),
    ).find(b => b.title === manager.translate("btn_export"))!;
    exportBtn.click();
    expect(startExport).toHaveBeenCalledTimes(1);
  });
});

describe("ExportControl ui — crop mode via ModeManager", () => {
  let manager: any;

  beforeEach(() => {
    manager = makeManager();
  });

  it("showCropBox sets ModeManager mode to 'selecting'", () => {
    showCropBox(manager);
    expect(manager.modes.getMode("ExportControl")).toBe("selecting");
  });

  it("removeCropBox resets ModeManager mode to null", () => {
    showCropBox(manager);
    expect(manager.modes.getMode("ExportControl")).toBe("selecting");
    removeCropBox(manager);
    expect(manager.modes.getMode("ExportControl")).toBeNull();
  });

  it("syncCropKeyboard tracks every crop-box transition", () => {
    // Leaflet's built-in handler pans/zooms on arrow keys and +/-; it must be
    // off while the crop box is being edited (arrow keys nudge instead of
    // panning), re-enabled when locked (the "+/- zoom" hint applies there) or
    // removed. Missing any of these four transitions would either let the
    // map fight the nudging or leave the map permanently without keyboard panning.
    showCropBox(manager);
    expect(manager.map.keyboard.disable).toHaveBeenCalledTimes(1);
    expect(manager.map.keyboard.enable).not.toHaveBeenCalled();

    manager.lockCropBox();
    expect(manager.map.keyboard.enable).toHaveBeenCalledTimes(1);

    manager.unlockCropBox();
    expect(manager.map.keyboard.disable).toHaveBeenCalledTimes(2);

    manager.removeCropBox();
    expect(manager.map.keyboard.enable).toHaveBeenCalledTimes(2);
  });

  it("syncCropKeyboard restores the pre-crop keyboard state, not a blind toggle", () => {
    // The keyboard handler is shared Leaflet state: a user who had it off
    // before opening the crop box must find it off again after the box is
    // removed — and a repeat sync while editing/locked must not overwrite
    // the recorded prior state. These fakes model the real contract
    // (enabled()/enable()/disable()) so a blind enable/disable in either
    // direction goes red.
    const makeKeyboard = (initiallyEnabled: boolean) => {
      let enabled = initiallyEnabled;
      return {
        enabled: () => enabled,
        enable: vi.fn(() => {
          enabled = true;
        }),
        disable: vi.fn(() => {
          enabled = false;
        }),
        isEnabled: () => enabled,
      };
    };

    // Initially disabled keyboard: editing disables (already off), locking
    // the box must NOT blindly re-enable it, and removing the box must
    // leave it exactly as found.
    let manager2 = makeManager();
    Object.assign(manager2.map, { keyboard: makeKeyboard(false) });
    showCropBox(manager2);
    expect(manager2.map.keyboard.enabled()).toBe(false);
    manager2.lockCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(false);
    manager2.unlockCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(false);
    manager2.removeCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(false);

    // Initially enabled keyboard: editing disables it, locking re-enables
    // it, removing leaves it enabled — and a second lock (no-op) plus a
    // redundant remove must not flip it either way.
    manager2 = makeManager();
    Object.assign(manager2.map, { keyboard: makeKeyboard(true) });
    showCropBox(manager2);
    expect(manager2.map.keyboard.enabled()).toBe(false);
    manager2.lockCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(true);
    manager2.lockCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(true);
    manager2.removeCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(true);
    manager2.removeCropBox();
    expect(manager2.map.keyboard.enabled()).toBe(true);
  });

  it("syncCropKeyboard tolerates a missing keyboard handler", () => {
    const manager3 = makeManager();
    Reflect.deleteProperty(manager3.map, "keyboard");
    showCropBox(manager3);
    expect(manager3.cropState).not.toBeNull();
    manager3.lockCropBox();
    manager3.removeCropBox();
    expect(manager3.cropState).toBeNull();
  });

  it("syncCropKeyboard tolerates a keyboard handler without enabled()", () => {
    // A wrapper/legacy double may expose only enable()/disable(). Entering
    // editing must still disable it (treating the unreported prior state
    // as enabled, the pre-record behavior), and leaving editing must
    // hand it back enabled.
    const manager4 = makeManager();
    let on = true;
    Object.assign(manager4.map, {
      keyboard: {
        enable: vi.fn(() => {
          on = true;
        }),
        disable: vi.fn(() => {
          on = false;
        }),
      },
    });
    showCropBox(manager4);
    expect(on).toBe(false);
    manager4.lockCropBox();
    expect(on).toBe(true);
    manager4.removeCropBox();
    expect(on).toBe(true);
  });

  it("syncCropKeyboard re-disables a keyboard externally re-enabled while the recorded state was off", () => {
    // Recorded state is authoritative when the handler can report itself:
    // if something re-enables the keyboard between crop editing and box
    // removal, removing the box must still hand back the recorded off.
    const manager5 = makeManager();
    let on = false;
    Object.assign(manager5.map, {
      keyboard: {
        enabled: () => on,
        enable: vi.fn(() => {
          on = true;
        }),
        disable: vi.fn(() => {
          on = false;
        }),
      },
    });
    showCropBox(manager5);
    expect(on).toBe(false);
    manager5.map.keyboard.enable();
    expect(on).toBe(true);
    manager5.removeCropBox();
    expect(on).toBe(false);
  });

  it("syncCropKeyboard leaves a recorded-off keyboard disabled when it still reports disabled", () => {
    const manager6 = makeManager();
    let on = false;
    Object.assign(manager6.map, {
      keyboard: {
        enabled: () => on,
        enable: vi.fn(() => {
          on = true;
        }),
        disable: vi.fn(() => {
          on = false;
        }),
      },
    });
    showCropBox(manager6);
    expect(on).toBe(false);
    manager6.removeCropBox();
    expect(on).toBe(false);
    expect(manager6.map.keyboard.enable).not.toHaveBeenCalled();
  });

  it("syncCropKeyboard keeps the first recorded state across re-entering editing (lock then unlock)", () => {
    // Entering editing records the prior state once; locking consumes
    // that record (restore), and unlocking re-enters editing and records
    // again from the then-current state. Here the keyboard starts off,
    // is externally re-enabled while the box is locked, and unlocking
    // must disable it for editing while remembering the state it found
    // at that moment (on) — so removal afterwards hands it back on, not
    // the stale first-entry off.
    const manager7 = makeManager();
    let on = false;
    Object.assign(manager7.map, {
      keyboard: {
        enabled: () => on,
        enable: vi.fn(() => {
          on = true;
        }),
        disable: vi.fn(() => {
          on = false;
        }),
      },
    });
    showCropBox(manager7);
    expect(on).toBe(false);
    manager7.lockCropBox();
    manager7.map.keyboard.enable();
    manager7.unlockCropBox();
    expect(on).toBe(false);
    manager7.removeCropBox();
    expect(on).toBe(true);
  });

  it("crop 'selecting' mode suspends layer interaction, removeCropBox restores it", () => {
    const el = document.createElement("path");
    el.classList.add("leaflet-interactive");
    const leaf = {
      options: { interactive: true },
      _map: manager.map,
      _path: el,
      _icon: undefined,
      _container: undefined,
      addInteractiveTarget: vi.fn(),
      removeInteractiveTarget: vi.fn(),
    };
    manager.map.eachLayer.mockImplementation((fn: (l: unknown) => void) =>
      fn({ eachLayer: (c: (l: unknown) => void) => c(leaf) }),
    );

    // Entering crop selection registers "selecting" → the centralized
    // ModeManager lock disables the feature layer so the crop drag isn't
    // interrupted by popups / feature handlers.
    showCropBox(manager);
    expect(leaf.options.interactive).toBe(false);
    expect(el.classList.contains("leaflet-interactive")).toBe(false);
    expect(leaf.removeInteractiveTarget).toHaveBeenCalledWith(el);

    // Cancelling / finishing the crop restores interaction.
    removeCropBox(manager);
    expect(leaf.options.interactive).toBe(true);
    expect(el.classList.contains("leaflet-interactive")).toBe(true);
    expect(leaf.addInteractiveTarget).toHaveBeenCalledWith(el);
  });
});

describe("ExportControl ui — hints and toolbar via the injected config", () => {
  /** Swap the manager's config/translate so hint text provably comes from the injection. */
  const inject = (manager: ExportManager, overrides: Partial<ComponentConfig> = {}) => {
    manager.config = {
      name: "ExportControl",
      localeCode: "en",
      maxPixels: 100,
      localeTables: {
        en: {
          "ExportControl.label_size_prefix": "SZ ",
          "ExportControl.label_size_suffix": " px",
          "ExportControl.err_too_large": "over the {limit} cap",
          "ExportControl.btn_export": "EXPORT",
          "ExportControl.btn_cancel": "CANCEL",
        },
      },
      ...overrides,
    } as ComponentConfig;
    manager.translate = createScopedTranslator(manager.config);
    return manager;
  };

  it("showGlobalHint uses the injected config name", () => {
    const manager = inject(makeManager());
    (manager.showGlobalHint as (text: string) => void)("working");
    expect(manager.map.foliplus.hint.set).toHaveBeenCalledWith(
      "ExportControl",
      "",
      "working",
      { duration: HINT_DURATION.PERSIST },
    );
  });

  it("size hint text comes from the injected config, not from window.CONFIG", () => {
    const manager = inject(makeManager());
    showCropBox(manager);
    const size = manager.map.foliplus.hint.set.mock.calls.find(
      (c: unknown[]) => c[1] === "size",
    );
    expect(size).toBeDefined();
    expect(size![0]).toBe("ExportControl");
    expect(size![2]).toContain("SZ ");
    expect(size![2]).toContain("px");
  });

  it("pixel-limit hint formats the config maxPixels when the crop overflows", () => {
    const manager = inject(makeManager());
    // checkPixelLimit reads the ambient manager CONFIG — the hint text itself
    // still comes from the injected table above.
    window.CONFIG = { ...window.CONFIG, maxPixels: 100 };
    showCropBox(manager);
    manager.cropState!.rect = { left: 0, top: 0, width: 50, height: 50 };
    manager.showHintWithInfo(manager.cropState!.rect);

    const limit = manager.map.foliplus.hint.set.mock.calls.find(
      (c: unknown[]) => c[1] === "limit",
    );
    expect(limit).toBeDefined();
    expect(limit![2]).toContain("over the 100 cap");
  });

  it("lockCropBox re-renders the toolbar with the injected titles", () => {
    const manager = inject(makeManager());
    showCropBox(manager);
    manager.lockCropBox();
    const titles = Array.from(manager.exportToolBar!.querySelectorAll("button")).map(
      b => (b as HTMLButtonElement).title,
    );
    expect(titles).toContain("EXPORT");
    expect(titles).toContain("CANCEL");
  });

  it("lockCropBox(true) skips the size hint", () => {
    const manager = inject(makeManager());
    showCropBox(manager);
    manager.lockCropBox(true);
    const texts = manager.map.foliplus.hint.set.mock.calls.map((c: unknown[]) =>
      String(c[1]),
    );
    // onMapChange may refresh the size hint, but the locked-instruction hint
    // is what skipHint suppresses.
    expect(texts.some((t: string) => t.includes("hint_locked"))).toBe(false);
  });

  it("showGlobalHint with loading passes the spinner flag through", () => {
    const manager = makeManager();
    showGlobalHint(manager, "Exporting map... (42%)", 0, true);
    expect(manager.map.foliplus.hint.set).toHaveBeenCalledWith(
      "ExportControl",
      "",
      "Exporting map... (42%)",
      { duration: 0, icon: "loading" },
    );
  });

  it("showGlobalHint defaults to the control icon for status messages", () => {
    const manager = makeManager();
    showGlobalHint(manager, "Export successful", 4000);
    expect(manager.map.foliplus.hint.set).toHaveBeenCalledWith(
      "ExportControl",
      "",
      "Export successful",
      { duration: 4000 },
    );
  });
});

describe("ExportControl ui — crop-state guards and locked map sync", () => {
  // bindMapSync routes the map move handler through throttleRaf, so a fired
  // "move" only lands on the next animation frame.  Queue the frames and flush
  // them explicitly instead of fighting the jsdom rAF loop.
  const rafQueue: Array<(t: number) => void> = [];
  const realRaf = globalThis.requestAnimationFrame;

  beforeEach(() => {
    rafQueue.length = 0;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb as (t: number) => void);
      return rafQueue.length;
    };
    globalThis.cancelAnimationFrame = () => undefined;
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = realRaf;
    document.body.innerHTML = "";
  });

  const flushRaf = () => {
    for (const cb of rafQueue.splice(0)) cb(0);
  };

  /** A map mock that records bound handlers so events can be fired on demand. */
  const eventsMap = () => {
    const handlers = new Map<string, Array<() => void>>();
    return {
      ...makeMapMock(),
      on: vi.fn((event: string, fn: unknown) => {
        const list = handlers.get(event) ?? [];
        list.push(fn as () => void);
        handlers.set(event, list);
      }),
      off: vi.fn((event: string, fn: unknown) => {
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter(h => h !== fn),
        );
      }),
      fire: (event: string) => {
        for (const fn of handlers.get(event) ?? []) fn();
      },
    };
  };

  const makeEventManager = () => {
    window.CONFIG = {
      ...window.CONFIG,
      name: "ExportControl",
      timeout: 7500,
      maxPixels: null,
      scale: 2,
      format: "png",
      filename: "map",
      quality: 0.9,
    };
    const map = eventsMap();
    const manager = new ExportManager(map, makeProducer(map).producer);
    manager.attachUI(asInvalidInput<HTMLElement>(null), document.createElement("div"));
    return { manager, map };
  };

  it("showCropBox is a no-op while a crop box is already open", () => {
    const manager = makeManager();
    showCropBox(manager);
    const first = manager.cropState;

    showCropBox(manager);

    expect(manager.cropState).toBe(first);
    expect(manager.mapContainer.querySelectorAll(".foliplus-export-box")).toHaveLength(
      1,
    );
    expect(manager.map.keyboard.disable).toHaveBeenCalledTimes(1);
  });

  it("showCropBox refuses to open while another component holds the map", () => {
    const manager = makeManager();
    ensureModes(manager.map).setMode("MeasureControl", "distance");

    showCropBox(manager);

    expect(manager.cropState).toBeNull();
    expect(manager.mapContainer.querySelectorAll(".foliplus-export-box")).toHaveLength(
      0,
    );
    expect(manager.map.foliplus.hint.set).toHaveBeenCalledWith(
      manager.config.name,
      "",
      manager.translate("blocked_measure"),
      { duration: HINT_DURATION.SHORT },
    );
  });

  it("showCropBox re-opens the previous geo bounds from savedBounds", () => {
    const manager = makeManager();
    manager.savedBounds = { nw: { lat: 10, lng: 20 }, se: { lat: 100, lng: 200 } };

    showCropBox(manager);

    expect(manager.cropState!.rect).toEqual({
      left: 20,
      top: 10,
      width: 180,
      height: 90,
    });
    expect(manager.map.latLngToContainerPoint).toHaveBeenCalledWith({
      lat: 10,
      lng: 20,
    });
    expect(manager.map.latLngToContainerPoint).toHaveBeenCalledWith({
      lat: 100,
      lng: 200,
    });
  });

  it("showCropBox clamps a remembered screen rect back inside the map", () => {
    // Container is 500x400, so a rect remembered near the far corner has to be
    // pulled back to CROP.MIN_SIZE from the edge.
    const manager = makeManager();
    manager.lastScreenRect = { left: 480, top: 380, width: 300, height: 300 };

    showCropBox(manager);

    expect(manager.cropState!.rect).toEqual({
      left: 500 - CONST.CROP.MIN_SIZE,
      top: 400 - CONST.CROP.MIN_SIZE,
      width: CONST.CROP.MIN_SIZE,
      height: CONST.CROP.MIN_SIZE,
    });
  });

  it("showCropBox still opens when the control never got a toolbar", () => {
    const map = makeMapMock();
    const manager = new ExportManager(map, makeProducer(map).producer);

    showCropBox(manager);

    expect(manager.cropState).not.toBeNull();
    expect(manager.cropState!.actions).toBeNull();
    expect(manager.map.keyboard.disable).toHaveBeenCalledTimes(1);
  });

  it("lockCropBox no-ops without a crop box and when it is already locked", () => {
    const manager = makeManager();
    manager.lockCropBox();
    expect(manager.cropState).toBeNull();

    showCropBox(manager);
    manager.lockCropBox();
    expect(manager.map.keyboard.enable).toHaveBeenCalledTimes(1);
    const first = manager.cropState;

    manager.lockCropBox();

    expect(manager.cropState).toBe(first);
    expect(manager.map.keyboard.enable).toHaveBeenCalledTimes(1);
  });

  it("unlockCropBox no-ops while the box is still unlocked", () => {
    const manager = makeManager();
    showCropBox(manager);
    const first = manager.cropState;

    manager.unlockCropBox();

    expect(manager.cropState).toBe(first);
    expect(manager.cropState!.isLocked).toBe(false);
    expect(manager.map.keyboard.disable).toHaveBeenCalledTimes(1);
  });

  it("map move and zoom only re-anchor a locked crop box", () => {
    const { manager, map } = makeEventManager();
    manager.onMapChange = vi.fn();
    showCropBox(manager);
    manager.lockCropBox();
    vi.mocked(manager.onMapChange).mockClear();

    // Locked (geo-anchored): a map move re-projects the box, zoomend refreshes it.
    map.fire("move");
    flushRaf();
    expect(manager.onMapChange).toHaveBeenCalledWith(true);
    map.fire("zoomend");
    expect(manager.onMapChange).toHaveBeenLastCalledWith();

    // Unlocked: a stray map event must not move the box the user is still editing.
    manager.cropState!.isLocked = false;
    vi.mocked(manager.onMapChange).mockClear();
    map.fire("move");
    flushRaf();
    map.fire("zoomend");
    expect(manager.onMapChange).not.toHaveBeenCalled();

    // unlockCropBox drops the bindings, so late events stay inert.
    manager.unlockCropBox();
    map.fire("move");
    flushRaf();
    expect(manager.onMapChange).not.toHaveBeenCalled();
  });

  it("removeCropBox is idempotent and tolerates a partially torn-down state", () => {
    const manager = makeManager();
    removeCropBox(manager);
    expect(manager.cropState).toBeNull();

    manager.cropState = {
      overlay: document.createElement("div"),
      box: asInvalidInput<HTMLElement>(null),
      rect: { left: 1, top: 2, width: 3, height: 4 },
      isLocked: false,
      actions: asInvalidInput<HTMLElement>(null),
    } as CropState;
    manager.cropPointerdownCleanup = vi.fn();

    expect(() => removeCropBox(manager)).not.toThrow();

    expect(manager.cropState).toBeNull();
    expect(manager.cropPointerdownCleanup).not.toHaveBeenCalled();
    expect(manager.lastScreenRect).toEqual({ left: 1, top: 2, width: 3, height: 4 });
  });
});
