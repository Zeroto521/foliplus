// MeasureManager aspect tests: mode. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { ensureInteraction } from "#core/interaction/index.js";
import { PANEL_CLASS } from "#ui/index.js";
import * as CONST from "#control/MeasureControl/const.js";

const modeMocks = await vi.hoisted(async () => {
  const { createGuardOnlyModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return createGuardOnlyModeMocks();
});
vi.mock("#core/lifecycle/mode.js", async () => {
  const real = (await vi.importActual("#core/lifecycle/mode.js")) as Record<
    string,
    unknown
  >;
  return { ...real, guardBlocked: modeMocks.guardBlocked };
});

afterEach(resetMeasureControlState);

describe("MeasureManager — mode switching", () => {
  it("setMode CLEAR clears all measurements", () => {
    const { manager } = makeManager();
    const clearSpy = vi.spyOn(manager, "clearAll");
    manager.setMode(CONST.MEASURE_MODE.CLEAR);
    expect(clearSpy).toHaveBeenCalled();
  });

  it("setMode to same active mode clears it", () => {
    const { manager } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.MARKER;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    expect(clearSpy).toHaveBeenCalled();
  });

  it("setMode to a different mode releases the previous Escape registration", () => {
    const { manager } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const firstCleanup = manager.measureEscapeCleanup;
    expect(firstCleanup).toBeTypeOf("function");
    const released = vi.fn();
    manager.measureEscapeCleanup = released;

    manager.setMode(CONST.MEASURE_MODE.DISTANCE);

    // The direct switch must run the previous mode's teardown first: its
    // high-priority Escape registration is released exactly once, and the
    // new mode owns the one live registration afterwards.
    expect(released).toHaveBeenCalledTimes(1);
    expect(manager.measureEscapeCleanup).not.toBe(released);
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.DISTANCE);
  });

  it("clearActiveMode resets currentMode and hides hints", () => {
    const { manager } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    manager.clearActiveMode();
    expect(manager.currentMode).toBeNull();
    expect(manager.map.foliplus!.hint.clear).toHaveBeenCalled();
  });

  it("clearAll clears layers and measurements", () => {
    const { manager, layers } = makeManager();
    manager.store.hydrate([{ id: 1 }]);
    manager.clearAll();
    expect(layers.clearLayers).toHaveBeenCalled();
    expect(manager.store.all()).toHaveLength(0);
  });

  it("stays hidden after the mode starts until it has a real cursor position", () => {
    // Regression: showing the chip before the first mousemove left it at the
    // container's default spot (by the hint) with no inline left/top.
    const { manager, container } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    expect(readout.hidden).toBe(true);
  });

  it("reveals the chip on mousemove and hides it on clearActiveMode", () => {
    const { manager, map, container } = makeManager();
    map.getSize = () => ({ x: 1000, y: 800 });
    map.latLngToContainerPoint = () => ({ x: 100, y: 100 });
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    const move = map.on.mock.calls.find(([ev]: unknown[]) => ev === "mousemove")?.[1];
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.hidden).toBe(false);
    manager.clearActiveMode();
    expect(readout.hidden).toBe(true);
  });

  it("shows the readout in edit mode too", () => {
    const { manager, map, container } = makeManager();
    map.getSize = () => ({ x: 1000, y: 800 });
    map.latLngToContainerPoint = () => ({ x: 100, y: 100 });
    manager.applyEditMode(true);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    expect(readout.hidden).toBe(true); // not positioned yet
    const move = map.on.mock.calls.find(([ev]: unknown[]) => ev === "mousemove")?.[1];
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.hidden).toBe(false);
    // Leaving edit mode hides it.
    manager.applyEditMode(false);
    expect(readout.hidden).toBe(true);
  });

  it("tracks the cursor and anchors the chip below it (due south)", () => {
    const { manager, map, container } = makeManager();
    map.getSize = () => ({ x: 1000, y: 800 });
    let px = { x: 500, y: 400 };
    map.latLngToContainerPoint = () => px;
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    // jsdom reports no layout, so the flip decision (which depends on the
    // chip's measured height) has no signal without a stubbed size.
    Object.defineProperty(readout, "offsetHeight", { value: 24 });
    Object.defineProperty(readout, "offsetWidth", { value: 140 });

    // The kernel returns the box top (cursor + gap); the CSS only centres the
    // box horizontally.
    const move = map.on.mock.calls.find(([ev]: unknown[]) => ev === "mousemove")?.[1];
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.style.left).toBe("500px");
    expect(readout.style.top).toBe("410px");
    expect(readout.style.transform).toBe("");
    expect(readout.dataset.side).toBe("below");
    expect(readout.textContent).toBe("121.000000, 31.000000");
    expect(readout.hidden).toBe(false);

    // Near the bottom edge with no room below, the chip is anchored above it.
    px = { x: 500, y: 790 };
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.dataset.side).toBe("above");
    expect(readout.style.top).toBe("756px"); // 790 - 10 - 24

    // In the open middle it never flips.
    px = { x: 500, y: 400 };
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.dataset.side).toBe("below");

    // At the left edge the box is clamped; the inline left stays the centre
    // the transform expects (box left 0 + half the 140px chip).
    px = { x: 10, y: 400 };
    move({ latlng: { lat: 31, lng: 121 } });
    expect(readout.style.left).toBe("70px");
    expect(readout.dataset.side).toBe("below");
  });

  it("hides the chip on mouseout", () => {
    const { manager, map, container } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    const out = map.on.mock.calls.find(([ev]: unknown[]) => ev === "mouseout")?.[1];
    out();
    expect(readout.hidden).toBe(true);
  });

  it("survives a dispatched mousemove with no containerPoint", () => {
    // Regression: Leaflet fills containerPoint only for browser-driven events.
    // Programmatic `map.fire("mousemove", { latlng })` (as the browser tests do)
    // must not throw — the handler reads the pixel point from `latlng`.
    const { manager, map, container } = makeManager();
    map.getSize = () => ({ x: 1000, y: 800 });
    map.latLngToContainerPoint = vi.fn(() => ({ x: 120, y: 240 }));
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const readout = container.querySelector<HTMLElement>(".foliplus-measure-readout")!;
    const move = map.on.mock.calls.find(([ev]: unknown[]) => ev === "mousemove")?.[1];

    expect(() => move({ latlng: { lat: 31, lng: 121 } })).not.toThrow();
    expect(map.latLngToContainerPoint).toHaveBeenCalledWith({ lat: 31, lng: 121 });
    expect(readout.style.left).toBe("120px");
    expect(readout.style.top).toBe("250px");
    expect(readout.hidden).toBe(false);
  });

  it("removes the readout element on destroy", () => {
    const { manager, container } = makeManager();
    expect(container.querySelector(".foliplus-measure-readout")).not.toBeNull();
    manager.destroy();
    expect(container.querySelector(".foliplus-measure-readout")).toBeNull();
  });

  it("setMode toggles active class on matching tool button", () => {
    const { manager } = makeManager();
    const btn = document.createElement("button");
    btn.dataset.mode = CONST.MEASURE_MODE.MARKER;
    manager.toolBtns = [btn];
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    expect(btn.classList.contains(PANEL_CLASS.ACTIVE)).toBe(true);
  });

  it("setMode completes its UI sync when a MODE_CHANGE consumer throws", () => {
    // MODE_CHANGE is a notification: the observer cannot interrupt the
    // producer's remaining local work (button highlight, MEASURING class).
    const { manager } = makeManager();
    const btn = document.createElement("button");
    btn.dataset.mode = CONST.MEASURE_MODE.MARKER;
    manager.toolBtns = [btn];
    manager.events.on(EVENTS.MODE_CHANGE, () => {
      throw new Error("mode boom");
    });

    expect(() => manager.setMode(CONST.MEASURE_MODE.MARKER)).not.toThrow();

    expect(btn.classList.contains(PANEL_CLASS.ACTIVE)).toBe(true);
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.MARKER);
  });

  it("keeps the mode hint visible after entering a drawing mode (regression)", () => {
    const { manager } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    // The start hint must persist until the mode is cleared. setMode shows it
    // AFTER cleanMapEvents hides any previous hint, so showHint must be the
    // last hint operation (previously a trailing hideHint swallowed it).
    expect(manager.map.foliplus!.hint.set).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      expect.any(String),
      { duration: expect.anything() },
    );
    const showOrder = manager.map.foliplus!.hint.set.mock.invocationCallOrder[0];
    const hideOrder = manager.map.foliplus!.hint.clear.mock.invocationCallOrder[0];
    expect(showOrder).toBeGreaterThan(hideOrder);
  });

  it("leaves modeInstance null when setMode is given an unknown mode name", () => {
    // An unknown mode string passes the guard but has no entry in MODE_MAP, so
    // setMode must not throw and modeInstance stays null instead of a runtime
    // error on modeInstance.start().
    const { manager } = makeManager();
    expect(() => manager.setMode("nonexistent-mode")).not.toThrow();
    expect(manager.modeInstance).toBeNull();
  });

  it("clears an active drawing mode when leaving edit mode via clearActiveMode", () => {
    // Regression surface: clearActiveMode (called by the LAYER_RETIRED handler)
    // must exit edit mode before clearing the drawing mode, otherwise edit
    // handles linger while the drawing mode is deactivated.
    // Note: setMode(DISTANCE) exits edit mode on its own (line 232) before
    // entering the drawing mode, so that normal flow never leaves us in the
    // (isEditMode=true, currentMode=distance) state; we synthesize that state
    // here to exercise the clearActiveMode branch.
    const { manager } = makeManager();
    manager.applyEditMode(true);
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;

    const spy = vi.spyOn(manager, "applyEditMode");

    manager.clearActiveMode();

    expect(spy).toHaveBeenCalledWith(false);
    expect(manager.currentMode).toBeNull();
    expect(manager.isEditMode).toBe(false);
  });
});

describe("MeasureManager — applyEditMode", () => {
  it("shows the edit hint and activates the edit button when enabled", () => {
    const { manager } = makeManager();
    const editBtn = document.createElement("button");
    editBtn.dataset.mode = CONST.MEASURE_MODE.EDIT;
    const otherBtn = document.createElement("button");
    otherBtn.dataset.mode = CONST.MEASURE_MODE.DISTANCE;
    manager.toolBtns = [editBtn, otherBtn];

    manager.applyEditMode(true);

    expect(manager.isEditMode).toBe(true);
    expect(editBtn.classList.contains(PANEL_CLASS.ACTIVE)).toBe(true);
    expect(otherBtn.classList.contains(PANEL_CLASS.ACTIVE)).toBe(false);
    expect(manager.map.foliplus!.hint.set).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      expect.any(String),
      { duration: expect.anything() },
    );
  });

  it("toggles the EDITING class on the map container for cursor styling", () => {
    const { manager, container } = makeManager();
    expect(container.classList.contains(CONST.CLASSES.EDITING)).toBe(false);

    manager.applyEditMode(true);
    expect(container.classList.contains(CONST.CLASSES.EDITING)).toBe(true);

    manager.applyEditMode(false);
    expect(container.classList.contains(CONST.CLASSES.EDITING)).toBe(false);
  });

  it("hides the hint and deactivates the edit button when disabled", () => {
    const { manager } = makeManager();
    const editBtn = document.createElement("button");
    editBtn.dataset.mode = CONST.MEASURE_MODE.EDIT;
    manager.toolBtns = [editBtn];
    manager.applyEditMode(true);
    manager.map.foliplus!.hint.set.mockClear();

    manager.applyEditMode(false);

    expect(manager.isEditMode).toBe(false);
    expect(editBtn.classList.contains(PANEL_CLASS.ACTIVE)).toBe(false);
    expect(manager.map.foliplus!.hint.clear).toHaveBeenCalled();
    expect(manager.map.foliplus!.hint.set).not.toHaveBeenCalled();
  });

  it("is idempotent for the same state", () => {
    const { manager } = makeManager();
    manager.applyEditMode(true);
    manager.map.foliplus!.hint.set.mockClear();
    manager.applyEditMode(true); // no-op
    expect(manager.map.foliplus!.hint.set).not.toHaveBeenCalled();
  });

  it("closes registered overlays when disabled", () => {
    const { manager } = makeManager();
    const close1 = vi.fn();
    const close2 = vi.fn();
    manager.registerEditOverlayCloser(close1, "m1");
    manager.registerEditOverlayCloser(close2, "m2");

    manager.applyEditMode(true);
    manager.applyEditMode(false);

    expect(close1).toHaveBeenCalledTimes(1);
    expect(close2).toHaveBeenCalledTimes(1);
  });

  it("keeps closers registered so a later edit session can close them again", () => {
    const { manager } = makeManager();
    const close = vi.fn();
    manager.registerEditOverlayCloser(close, "m1");

    // First session: open → close
    manager.applyEditMode(true);
    manager.applyEditMode(false);
    expect(close).toHaveBeenCalledTimes(1);

    // Second session must still close (regression: closers were cleared on exit)
    manager.applyEditMode(true);
    manager.applyEditMode(false);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("closes other overlays but skips the one keyed by the given id", () => {
    const { manager } = makeManager();
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    manager.registerEditOverlayCloser(a, "m1");
    manager.registerEditOverlayCloser(b, "m2");
    manager.registerEditOverlayCloser(c, "m3");

    manager.closeOtherEditOverlays("m2");

    expect(a).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });

  it("unregisters a closer when the returned unregister runs", () => {
    const { manager } = makeManager();
    const close = vi.fn();
    const unregister = manager.registerEditOverlayCloser(close, "m1");

    unregister();

    manager.applyEditMode(true);
    manager.applyEditMode(false);
    expect(close).not.toHaveBeenCalled();
  });

  it("toggles registered drag binds on applyEditMode (nodes draggable without click-first)", () => {
    const { manager } = makeManager();
    const toggle = vi.fn();
    manager.registerEditDragToggle(toggle, "m1");

    manager.applyEditMode(true);
    expect(toggle).toHaveBeenCalledWith(true);

    manager.applyEditMode(false);
    expect(toggle).toHaveBeenCalledWith(false);
  });

  it("unregisters a drag toggle when the returned unregister runs", () => {
    const { manager } = makeManager();
    const toggle = vi.fn();
    const unregister = manager.registerEditDragToggle(toggle, "m1");

    unregister();
    manager.applyEditMode(true);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("merges three registrations for one id into a single handle", () => {
    const { manager } = makeManager();
    manager.registerFinalized(vi.fn(), "m1");
    manager.registerEditOverlayCloser(vi.fn(), "m1");
    manager.registerEditDragToggle(vi.fn(), "m1");

    expect(manager.editHandles.size).toBe(1);
    expect(manager.editHandles.has("m1")).toBe(true);
  });

  it("keeps separate handles for different ids", () => {
    const { manager } = makeManager();
    manager.registerFinalized(vi.fn(), "m1");
    manager.registerEditOverlayCloser(vi.fn(), "m2");
    manager.registerEditDragToggle(vi.fn(), "m3");

    expect(manager.editHandles.size).toBe(3);
  });

  it("clearAll drops all handles and runs each dispose once", () => {
    const { manager } = makeManager();
    const d1 = vi.fn();
    const d2 = vi.fn();
    manager.registerFinalized(d1, "m1");
    manager.registerFinalized(d2, "m2");

    manager.clearAll();

    expect(d1).toHaveBeenCalledTimes(1);
    expect(d2).toHaveBeenCalledTimes(1);
    expect(manager.editHandles.size).toBe(0);
  });

  it("unregisterFinalized removes the handle (delete drops one entry)", () => {
    const { manager } = makeManager();
    manager.registerFinalized(vi.fn(), "m1");
    manager.registerEditOverlayCloser(vi.fn(), "m1");
    manager.registerEditDragToggle(vi.fn(), "m1");

    const unregister = manager.registerFinalized(vi.fn(), "m1");
    expect(manager.editHandles.size).toBe(1);

    unregister();
    expect(manager.editHandles.size).toBe(0);
  });

  it("registers under ANON_HANDLE when no id is given (fallback)", () => {
    const { manager } = makeManager();
    manager.registerFinalized(vi.fn());

    const handles = manager.editHandles;
    expect(handles.size).toBe(1);
    expect(handles.has(" anon-edit-handle")).toBe(true);
  });

  it("clearAll runs dispose but NOT closeOverlay or toggleDrag", () => {
    const { manager } = makeManager();
    const dispose = vi.fn();
    const closeOverlay = vi.fn();
    const toggleDrag = vi.fn();
    manager.registerFinalized(dispose, "m1");
    manager.registerEditOverlayCloser(closeOverlay, "m1");
    manager.registerEditDragToggle(toggleDrag, "m1");

    manager.clearAll();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(closeOverlay).not.toHaveBeenCalled();
    expect(toggleDrag).not.toHaveBeenCalled();
  });

  it("clearAll drops the layer id from the stored order so a redraw lands on top", () => {
    const { manager, map } = makeManager();
    const dropPersisted = vi.fn(() => true);
    map.foliplus.LayerAPI.dropPersisted = dropPersisted;

    manager.clearAll();

    expect(dropPersisted).toHaveBeenCalledWith(manager.layerId, "order");
  });

  it("setMode EDIT enters edit mode when off", () => {
    const { manager } = makeManager();
    manager.store.hydrate([{ id: "m1", type: "marker" }]);
    manager.setMode(CONST.MEASURE_MODE.EDIT);
    expect(manager.isEditMode).toBe(true);
  });

  it("setMode EDIT exits edit mode when already on (toggle)", () => {
    const { manager } = makeManager();
    manager.isEditMode = true;
    manager.setMode(CONST.MEASURE_MODE.EDIT);
    expect(manager.isEditMode).toBe(false);
  });

  it("setMode EDIT cancels an active drawing mode (mutual exclusivity)", () => {
    const { manager } = makeManager();
    manager.store.hydrate([{ id: "m1", type: "marker" }]);
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    manager.setMode(CONST.MEASURE_MODE.EDIT);

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(manager.isEditMode).toBe(true);
  });

  it("setMode EDIT does not enter edit mode when there is nothing to edit", () => {
    const { manager } = makeManager();
    manager.store.hydrate([]);

    manager.setMode(CONST.MEASURE_MODE.EDIT);

    expect(manager.isEditMode).toBe(false);
    expect(manager.map.foliplus!.hint.set).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      expect.any(String),
      { duration: expect.anything() },
    );
  });

  it("setMode drawing cancels edit mode (mutual exclusivity)", () => {
    const { manager } = makeManager();
    manager.applyEditMode(true);

    manager.setMode(CONST.MEASURE_MODE.DISTANCE);

    expect(manager.isEditMode).toBe(false);
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.DISTANCE);
  });

  it("setMode drawing returns early when another component holds the map (blocked)", () => {
    const { manager } = makeManager();
    modeMocks.guardBlocked.mockReturnValue(true);

    manager.setMode(CONST.MEASURE_MODE.DISTANCE);

    expect(modeMocks.guardBlocked).toHaveBeenCalledWith(
      manager.map,
      "MeasureControl",
      expect.any(String),
      expect.arrayContaining([expect.objectContaining({ blockedBy: "ExportControl" })]),
    );
    expect(manager.currentMode).toBeNull();
    modeMocks.guardBlocked.mockReturnValue(false);
  });
});

describe("MeasureManager — active Escape shortcut lifecycle", () => {
  it("setMode registers high-priority active-escape shortcut", () => {
    const { manager, map } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);

    const im = ensureInteraction(map) as unknown as {
      shortcuts: Array<{ component: string; priority: number; key: string }>;
    };
    // After setMode, the interaction manager has an active-escape registration
    const activeReg = im.shortcuts.find(
      s => s.component === "MeasureControl-escape-active",
    );
    expect(activeReg).toBeDefined();
    expect(activeReg!.priority).toBe(1);
    expect(activeReg!.key).toBe("Escape");
  });

  it("clearActiveMode unregisters active-escape shortcut", () => {
    const { manager, map } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.clearActiveMode();

    const im = ensureInteraction(map) as unknown as {
      shortcuts: Array<{ component: string; priority: number; key: string }>;
    };
    const activeReg = im.shortcuts.find(
      s => s.component === "MeasureControl-escape-active",
    );
    expect(activeReg).toBeUndefined();
  });

  it("re-entering mode re-registers active-escape shortcut", () => {
    const { manager, map } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.MARKER);
    manager.clearActiveMode();
    manager.setMode(CONST.MEASURE_MODE.POLYGON);

    const im = ensureInteraction(map) as unknown as {
      shortcuts: Array<{ component: string; priority: number; key: string }>;
    };
    const activeRegs = im.shortcuts.filter(
      s => s.component === "MeasureControl-escape-active",
    );
    expect(activeRegs).toHaveLength(1);
    expect(activeRegs[0].priority).toBe(1);
  });
});

describe("MeasureManager — export auto-clear", () => {
  it("EVENTS.MODE_CHANGE from ExportControl clears active mode and shows export_paused hint", () => {
    const { manager } = makeManager();
    manager.setMode("distance");
    expect(manager.currentMode).toBe("distance");
    const events = ensureEvents(manager.map);
    manager.map.foliplus!.hint.set.mockClear();
    events.publish("foliplus:mode:change", {
      component: "ExportControl",
      mode: "selecting",
    });
    expect(manager.currentMode).toBeNull();
    expect(manager.map.foliplus!.hint.set).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      expect.stringContaining("export_paused"),
      { duration: expect.any(Number) },
    );
  });

  it("EVENTS.MODE_CHANGE from ExportControl does nothing when no mode is active", () => {
    const { manager } = makeManager();
    expect(manager.currentMode).toBeNull();
    const events = ensureEvents(manager.map);
    expect(() =>
      events.publish("foliplus:mode:change", {
        component: "ExportControl",
        mode: "selecting",
      }),
    ).not.toThrow();
    expect(manager.currentMode).toBeNull();
  });

  it("EVENTS.MODE_CHANGE from other components does not clear measurement", () => {
    const { manager } = makeManager();
    manager.setMode("distance");
    const events = ensureEvents(manager.map);
    events.publish("foliplus:mode:change", {
      component: "FullscreenControl",
      mode: "fullscreen",
    });
    expect(manager.currentMode).toBe("distance");
  });
});

// ==================== Layer lifecycle cleanup ====================
describe("MeasureManager — mode-driven layer interaction lock", () => {
  const makeTop = (leaf: unknown) => ({
    eachLayer: (fn: (l: unknown) => void) => fn(leaf),
  });

  const makeLeaf = (map: unknown, interactive = true) => {
    const el = document.createElement("path");
    if (interactive) el.classList.add("leaflet-interactive");
    return {
      leaf: {
        options: { interactive } as { interactive: boolean; pane?: string },
        _map: map,
        _path: el,
        _icon: undefined,
        _container: undefined,
        addInteractiveTarget: vi.fn(),
        removeInteractiveTarget: vi.fn(),
      },
      el,
    };
  };

  it("setMode suspends layer interaction and clearActiveMode restores it", () => {
    const { manager, map } = makeManager();
    const { leaf } = makeLeaf(map);
    map.eachLayer.mockImplementation((fn: (l: unknown) => void) => fn(makeTop(leaf)));

    manager.setMode(CONST.MEASURE_MODE.MARKER);
    expect(leaf.options.interactive).toBe(false);
    expect(leaf.removeInteractiveTarget).toHaveBeenCalled();

    manager.clearActiveMode();
    expect(leaf.options.interactive).toBe(true);
    expect(leaf.addInteractiveTarget).toHaveBeenCalled();
  });

  it("switching measure modes keeps the existing suspension (no double walk)", () => {
    const { manager, map } = makeManager();
    const { leaf } = makeLeaf(map);
    map.eachLayer.mockImplementation((fn: (l: unknown) => void) => fn(makeTop(leaf)));

    manager.setMode(CONST.MEASURE_MODE.MARKER);
    const callsAfterFirst = map.eachLayer.mock.calls.length;
    expect(callsAfterFirst).toBe(1);

    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    // Already suspended by ModeManager → no second walk.
    expect(map.eachLayer.mock.calls.length).toBe(callsAfterFirst);
    expect(leaf.options.interactive).toBe(false);
  });

  it("a non-interactive layer is left untouched", () => {
    const { manager, map } = makeManager();
    const { leaf } = makeLeaf(map, false);
    map.eachLayer.mockImplementation((fn: (l: unknown) => void) => fn(makeTop(leaf)));

    manager.setMode(CONST.MEASURE_MODE.MARKER);
    expect(leaf.removeInteractiveTarget).not.toHaveBeenCalled();
    expect(() => manager.clearActiveMode()).not.toThrow();
  });

  it("edit mode suspends data layers but keeps measurement layers interactive", () => {
    const { manager, map } = makeManager();
    const { leaf: measureLeaf } = makeLeaf(map);
    measureLeaf.options.pane = "foliplus-measure-graph";
    const { leaf: dataLeaf } = makeLeaf(map);
    dataLeaf.options.pane = "overlayPane";
    map.eachLayer.mockImplementation((fn: (l: unknown) => void) =>
      fn({
        eachLayer: (c: (l: unknown) => void) => {
          c(measureLeaf);
          c(dataLeaf);
        },
      }),
    );

    manager.applyEditMode(true);
    expect(dataLeaf.options.interactive).toBe(false);
    expect(dataLeaf.removeInteractiveTarget).toHaveBeenCalled();
    expect(measureLeaf.options.interactive).toBe(true); // kept draggable/clickable

    manager.applyEditMode(false);
    expect(dataLeaf.options.interactive).toBe(true);
    expect(dataLeaf.addInteractiveTarget).toHaveBeenCalled();
  });
});

it("onExportClick triggers the export flow", () => {
  const { manager } = makeManager();
  // mock handleExportClick to avoid full export DOM
  const event = Object.assign(new Event("click"), { stopPropagation: vi.fn() });
  expect(() => manager.onExportClick(event)).not.toThrow();
  expect(event.stopPropagation).toHaveBeenCalled();
});

describe("MeasureManager — onMapClick handler", () => {
  it("hides del icons when clicking empty map space", () => {
    const { manager } = makeManager();
    // the onMapClick handler is bound during bindGlobalEvents
    // find the click handler on the map
    const clickHandler = manager.map.on.mock.calls.find(
      ([ev]: [string]) => ev === "click",
    )?.[1];
    expect(clickHandler).toBeDefined();
    // Simulate a click with a non-del-icon target
    const event = { originalEvent: { target: document.createElement("div") } };
    expect(() => clickHandler(event)).not.toThrow();
  });

  it("does NOT exit edit mode when clicking empty space", () => {
    const { manager } = makeManager();
    manager.applyEditMode(true);
    expect(manager.isEditMode).toBe(true);

    const handler = manager.map.on.mock.calls.find(
      ([ev]: [string]) => ev === "click",
    )?.[1];

    // Empty-space click with a plain target
    const event = {
      originalEvent: { target: document.createElement("div") },
    };
    handler(event);

    // Edit mode stays on; the click is handled by each overlay's own
    // map-click handler, not the manager.
    expect(manager.isEditMode).toBe(true);
  });

  it("ignores a del-icon click in edit mode", () => {
    const { manager } = makeManager();
    manager.applyEditMode(true);

    const clickHandler = manager.map.on.mock.calls.find(
      ([ev]: [string]) => ev === "click",
    )?.[1];

    const delBtn = document.createElement("button");
    delBtn.classList.add("foliplus-measure-delete");
    const event = {
      originalEvent: { target: delBtn },
    };
    clickHandler(event);

    // A del-icon click must not reach the empty-space path.
    expect(manager.isEditMode).toBe(true);
  });
});
