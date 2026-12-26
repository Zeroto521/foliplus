// MeasureManager aspect tests: lifecycle. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import { createLabelFixture, finalizeDistance } from "./index.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import * as CONST from "#control/MeasureControl/const.js";
import type { MeasureManager } from "#control/MeasureControl/manager/index.js";

const placeLabels = vi.hoisted(() => vi.fn(() => 0));
vi.mock("#control/MeasureControl/collision.js", () => ({
  placeLabels,
  mapProjector: () => ({ box: () => ({ x: 0, y: 0, w: 64, h: 18 }) }),
}));

const {
  makeLabelMarker,
  flushRaf,
  makeLabelManager,
  install: installLabelFixture,
} = createLabelFixture(placeLabels);
installLabelFixture();

afterEach(resetMeasureControlState);

describe("MeasureManager — global events", () => {
  it("onUnload clears active mode and layers without wiping measurements", () => {
    const { manager, map, layers } = makeManager();
    manager.store.hydrate([{ id: 1, type: "marker" }]);
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    // onUnload is bound via this.map.on("unload", ...). Leaflet fires all
    // bound handlers on unload, so invoke every "unload" handler the manager
    // registered (InteractionManager's own unload cleanup runs first).
    const unloadHandlers = map.on.mock.calls
      .filter(([ev]) => ev === "unload")
      .map(c => c[1] as () => void);
    expect(unloadHandlers.length).toBeGreaterThanOrEqual(1);
    unloadHandlers.forEach((h: () => void) => h());
    expect(manager.currentMode).toBeNull();
    expect(layers.clearLayers).toHaveBeenCalled();
    expect(layers.unregister).toHaveBeenCalled();
    expect(layers.removeLayer).not.toHaveBeenCalled();
    expect(manager.store.all()).toHaveLength(1);
  });

  it("Escape keydown calls clearActiveMode when mode is active", () => {
    const { manager } = makeManager();
    const spy = vi.spyOn(manager, "clearActiveMode");
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    // The Escape shortcut is registered via registerInteractions →
    // InteractionManager, which listens on document. Dispatch a real keydown
    // so the handler reaches onKeyDown through the real routing path.
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(spy).toHaveBeenCalled();
  });
  it("onKeyDown returns early when the mode finalized the drawing", () => {
    // The document-level shortcut (interaction.ts) is the primary Escape
    // entry; this pins the manager-level handler too, so the early return
    // cannot rot into a second clearActiveMode call.
    const { manager } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.modeInstance!.finishOnExit = () => true;
    const spy = vi.spyOn(manager, "clearActiveMode");

    manager.onKeyDown(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(spy).not.toHaveBeenCalled();
  });
  it("Escape keydown returns early when the mode finalized the drawing", () => {
    // The finish path ends the mode itself; routing must not clear it again.
    const { manager } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.modeInstance!.finishOnExit = () => true;
    const spy = vi.spyOn(manager, "clearActiveMode");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(spy).not.toHaveBeenCalled();
  });

  it("Escape keydown leaves edit mode when no draw mode is active", () => {
    const { manager } = makeManager();
    manager.isEditMode = true;
    const spy = vi.spyOn(manager, "applyEditMode");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(spy).toHaveBeenCalledWith(false);
  });

  it("Escape while a distance draw is in flight drops the empty measure row", () => {
    // clearActiveMode hands the surface back to the factory via unregister();
    // an in-flight draw holds nothing finalized, so the empty measure row
    // leaves the LayerControl panel with the cancel.
    const { manager, layers } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(layers.register).toHaveBeenCalled();
    expect(layers.unregister).toHaveBeenCalled();
    expect(layers.registered).toBe(false);
    expect(layers.clearLayers).not.toHaveBeenCalled();
  });

  it("Escape with a complete in-flight distance (2 points) finalizes and keeps the row", () => {
    // finishOnExit returns true for a geometry-complete in-flight draw (2+
    // points); the finish path itself ends the mode and populates content, so
    // the ESC routing must NOT call clearActiveMode again (that would be a
    // no-op on content — this test pins that routing via a stub finishOnExit
    // because the fixture L mocks cannot drive real finishDist internals).
    const { manager, layers } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.modeInstance!.finishOnExit = () => {
      layers.registerItemLayers("d1", [{ _finalPoly: true }]);
      manager.clearActiveMode();
      return true;
    };

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(layers.registered).toBe(true);
    expect(manager.currentMode).toBeNull();
  });

  it("Escape with an incomplete in-flight distance (1 point) drops the row", () => {
    // 1 point is too sparse to finalize; finishOnExit returns false and the
    // caller calls clearActiveMode → unregister sees no content → row drops.
    const { manager, layers } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.modeInstance!.finishOnExit = () => false;

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(layers.registered).toBe(false);
  });

  it("Escape after a finalized distance keeps the measure row registered", () => {
    // The finalized leaves belong to this measurement's registerItemLayers
    // entry, so the surface still holds content when Escape ends the mode and
    // the content-driven unregister keeps the row. clearLayers (CLEAR /
    // destroy / unload) is the path that removes the content outright.
    const { manager, layers } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    finalizeDistance(manager);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(layers.registered).toBe(true);
  });

  it("Escape keydown does nothing when no mode is active", () => {
    const { manager } = makeManager();
    const spy = vi.spyOn(manager, "clearActiveMode");
    manager.currentMode = null;
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it("Escape keydown exits edit mode when no drawing mode is active", () => {
    const { manager } = makeManager();
    const spy = vi.spyOn(manager, "applyEditMode");
    manager.applyEditMode(true);
    manager.currentMode = null;
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(spy).toHaveBeenCalledWith(false);
  });

  it("non-Escape keydown is ignored by the manager's keydown handler", () => {
    // The manager's onKeyDown only acts on Escape; every other key returns
    // early and must not clear mode or edit state.
    const { manager } = makeManager();
    const clearSpy = vi.spyOn(manager, "clearActiveMode");
    const editSpy = vi.spyOn(manager, "applyEditMode");
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(clearSpy).not.toHaveBeenCalled();
    expect(editSpy).not.toHaveBeenCalled();
  });
});

describe("MeasureManager — cleanMapEvents", () => {
  it("cleans up modeInstance and hides hints", () => {
    const { manager } = makeManager();
    const mode = { cleanup: vi.fn() };
    manager.modeInstance = mode as unknown as MeasureManager["modeInstance"];
    manager.cleanMapEvents();
    expect(mode.cleanup).toHaveBeenCalled();
    expect(manager.modeInstance).toBeNull();
  });

  it("cleanMapEvents is safe when no modeInstance", () => {
    const { manager } = makeManager();
    expect(() => manager.cleanMapEvents()).not.toThrow();
  });
});

describe("MeasureManager — EVENTS.LAYER_RETIRED auto-cleanup", () => {
  it("clears active mode when own layer is removed via EVENTS.LAYER_RETIRED event", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    // Simulate the LayerControl panel deleting the measure layer
    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: manager.layerId });

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(manager.currentMode).toBeNull();
  });

  it("does NOT react when a different layer is removed", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: "some_other_layer" });

    expect(clearSpy).not.toHaveBeenCalled();
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.DISTANCE);
  });

  it("does NOT react when EVENTS.LAYER_RETIRED has no id payload", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED as string, {});

    expect(clearSpy).not.toHaveBeenCalled();
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.DISTANCE);
  });

  it("does NOT react when EVENTS.LAYER_RETIRED is called with undefined payload", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED as string);

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("destroy unsubscribes from EVENTS.LAYER_RETIRED (no reaction after destroy)", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;

    const clearSpy = vi.spyOn(manager, "clearActiveMode");
    manager.destroy();
    // destroy() itself calls clearActiveMode() via clearAll(); reset the spy
    // so we can assert the EVENTS.LAYER_RETIRED handler no longer fires.
    clearSpy.mockClear();

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: manager.layerId });

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("destroy unsubscribes from EVENTS.MODE_CHANGE (no reaction after destroy)", () => {
    const { manager, map } = makeManager();
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;

    const clearSpy = vi.spyOn(manager, "clearActiveMode");
    manager.destroy();
    clearSpy.mockClear();

    const bus = ensureEvents(map);
    bus.publish(EVENTS.MODE_CHANGE, {
      component: "ExportControl",
      mode: "crop",
    });

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("works with namespaced layer ID (opts.id)", () => {
    const { manager, map } = makeManager({ id: "map2" });
    expect(manager.layerId).toBe("foliplus_measure_map2");
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: "foliplus_measure_map2" });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(manager.currentMode).toBeNull();
  });

  it("ignores default ID when using namespaced layer ID", () => {
    const { manager, map } = makeManager({ id: "map2" });
    manager.currentMode = CONST.MEASURE_MODE.DISTANCE;
    const clearSpy = vi.spyOn(manager, "clearActiveMode");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: "foliplus_measure" });
    expect(clearSpy).not.toHaveBeenCalled();
    expect(manager.currentMode).toBe(CONST.MEASURE_MODE.DISTANCE);
  });
});

describe("MeasureManager — EVENTS.LAYER_DELETED auto-clear", () => {
  it("clears all measurements when own layer is deleted via EVENTS.LAYER_DELETED", () => {
    const { manager, map } = makeManager();
    const clearSpy = vi.spyOn(manager, "clearAll");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_DELETED, { id: manager.layerId });

    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("does NOT react when a different layer is deleted", () => {
    const { manager, map } = makeManager();
    const clearSpy = vi.spyOn(manager, "clearAll");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_DELETED, { id: "some_other_layer" });

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("LAYER_RETIRED is a separate channel and does not trigger the LAYER_DELETED handler", () => {
    // LAYER_RETIRED clears active mode only; LAYER_DELETED clears the store.
    // Confusing the two would leave a user's "clear data" request unhandled.
    const { manager, map } = makeManager();
    const clearSpy = vi.spyOn(manager, "clearAll");

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_RETIRED, { id: manager.layerId });

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("destroy unsubscribes LAYER_DELETED so post-destroy emits are ignored", () => {
    const { manager, map } = makeManager();
    manager.destroy();

    const bus = ensureEvents(map);
    const clearSpy = vi.spyOn(manager, "clearAll");
    bus.emit(EVENTS.LAYER_DELETED, { id: manager.layerId });

    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("destroy skips offLayerDeleted when it was never bound", () => {
    const { manager } = makeManager();
    manager.offLayerDeleted = null as unknown as typeof manager.offLayerDeleted; // negative: unbound teardown
    expect(() => manager.destroy()).not.toThrow();
  });
});

describe("MeasureManager — export click", () => {
  it("bindExportClick registers the click handler", () => {
    const { manager } = makeManager();
    const btn = document.createElement("button");
    expect(() => manager.bindExportClick(btn)).not.toThrow();
  });
});

// ==================== Measure-mode layer interaction lock (mode-driven) ====================
// The lock lives in core/mode ModeManager; these tests pin the MeasureManager
// integration: setMode/clearActiveMode flow through the centralized lock.
describe("MeasureManager — map event binding", () => {
  it("binds move/zoom/resize events lazily on the first label", () => {
    const { manager, map } = makeLabelManager();

    expect(map.on).not.toHaveBeenCalledWith("moveend", expect.any(Function));

    manager.registerLabel(makeLabelMarker(), 60);

    expect(map.on).toHaveBeenCalledWith("moveend", expect.any(Function));
    expect(map.on).toHaveBeenCalledWith("zoomend", expect.any(Function));
    expect(map.on).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("unbinds all map events when the last label is removed", () => {
    const { manager, map } = makeLabelManager();
    const marker = makeLabelMarker();

    const unregister = manager.registerLabel(marker, 60);
    flushRaf();

    unregister();
    flushRaf();

    expect(map.off).toHaveBeenCalledWith("moveend", expect.any(Function));
    expect(map.off).toHaveBeenCalledWith("zoomend", expect.any(Function));
    expect(map.off).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("keeps map events bound while a second label is still registered", () => {
    const { manager } = makeLabelManager();
    const a = makeLabelMarker();
    const b = makeLabelMarker();

    const unregisterA = manager.registerLabel(a, 60);
    flushRaf();
    manager.registerLabel(b, 60);
    flushRaf();

    unregisterA();
    flushRaf();

    expect(placeLabels).toHaveBeenCalledTimes(3);
    expect(manager.map.off).not.toHaveBeenCalledWith("moveend", expect.any(Function));
  });

  it("rebinds map events after a fresh register following a full unbind", () => {
    const { manager, map } = makeLabelManager();
    const marker = makeLabelMarker();

    const unregister = manager.registerLabel(marker, 60);
    flushRaf();
    unregister();
    flushRaf();

    const offBefore = map.off.mock.calls.length;

    manager.registerLabel(marker, 60);
    flushRaf();

    expect(map.on).toHaveBeenCalledWith("moveend", expect.any(Function));
    expect(map.on).toHaveBeenCalledWith("zoomend", expect.any(Function));
    expect(map.on).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(map.off.mock.calls.length).toBe(offBefore);
  });
});

describe("MeasureManager — label cleanup", () => {
  it("destroy clears the label set and unbinds map events", () => {
    const { manager, map } = makeLabelManager();
    const marker = makeLabelMarker();

    manager.registerLabel(marker, 60);
    flushRaf();

    manager.destroy();

    expect(map.off).toHaveBeenCalledWith("moveend", expect.any(Function));
    expect(map.off).toHaveBeenCalledWith("zoomend", expect.any(Function));
    expect(map.off).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("destroy tolerates an unflushed rAF — the pending plan runs against an empty set", () => {
    const { manager } = makeLabelManager();
    const marker = makeLabelMarker();
    placeLabels.mockClear();

    manager.registerLabel(marker, 60);
    // Do not flush rAF — leave a plan in flight.
    manager.destroy();

    // Now drain the pending rAF; it must not throw even though the manager
    // has cleared collidableLabels. planLabels() returns early (empty set) so
    // placeLabels is never reached.
    expect(() => flushRaf()).not.toThrow();
    expect(placeLabels).not.toHaveBeenCalled();
  });

  it("destroy unbinds map events safely even when no label was ever registered", () => {
    const { manager, map } = makeLabelManager();

    expect(() => manager.destroy()).not.toThrow();
    expect(map.off).not.toHaveBeenCalledWith("moveend", expect.any(Function));
  });

  it("styleApply.labelShow calls setLabelsVisible", () => {
    const { manager, map } = makeLabelManager();
    const createLayers = (
      map.foliplus!.LayerAPI as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as {
      styleApply: (patch: { label?: Record<string, unknown> }) => void;
    };
    const spy = vi.spyOn(manager, "setLabelsVisible");

    opts.styleApply({ label: { show: false } });

    expect(spy).toHaveBeenCalledWith(false);
  });

  it("styleApply.labelCollide calls setLabelCollide", () => {
    const { manager, map } = makeLabelManager();
    const createLayers = (
      map.foliplus!.LayerAPI as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as {
      styleApply: (patch: { label?: Record<string, unknown> }) => void;
    };
    const spy = vi.spyOn(manager, "setLabelCollide");

    opts.styleApply({ label: { collide: false } });

    expect(spy).toHaveBeenCalledWith(false);
  });

  it("styleApply ignores a patch without typed label fields", () => {
    const { manager, map } = makeLabelManager();
    const createLayers = (
      map.foliplus!.LayerAPI as unknown as { createLayers: ReturnType<typeof vi.fn> }
    ).createLayers;
    const opts = createLayers.mock.calls[0][0] as {
      styleApply: (patch: { label?: Record<string, unknown> }) => void;
    };
    const visible = vi.spyOn(manager, "setLabelsVisible");
    const collide = vi.spyOn(manager, "setLabelCollide");

    opts.styleApply({});
    opts.styleApply({ label: {} });

    expect(visible).not.toHaveBeenCalled();
    expect(collide).not.toHaveBeenCalled();
  });

  it("labelShow reflects the live value set by setLabelsVisible", () => {
    const { manager } = makeLabelManager();
    expect(manager.labelShow).toBe(true);

    manager.setLabelsVisible(false);
    expect(manager.labelShow).toBe(false);
  });

  it("setLabelsVisible tolerates a marker whose chip is missing", () => {
    const { manager } = makeLabelManager();
    // A marker with no DOM element — labelChipOf returns null.
    const bareMarker = { getElement: vi.fn(() => null), on: vi.fn(), off: vi.fn() };
    manager.registerLabel(bareMarker as unknown as L.Marker, 60);

    expect(() => manager.setLabelsVisible(false)).not.toThrow();
  });

  it("registerLabel with label_show=false tolerates a marker whose chip is missing", () => {
    const { manager } = makeLabelManager({ label_show: false });
    const bareMarker = { getElement: vi.fn(() => null), on: vi.fn(), off: vi.fn() };

    expect(() =>
      manager.registerLabel(bareMarker as unknown as L.Marker, 60),
    ).not.toThrow();
  });

  it("destroy calls offModeChange and offLayerRetired when set", () => {
    const { manager, map } = makeLabelManager();
    const offModeChange = vi.fn();
    const offLayerRetired = vi.fn();
    (manager as unknown as { offModeChange: () => void }).offModeChange = offModeChange;
    (manager as unknown as { offLayerRetired: () => void }).offLayerRetired =
      offLayerRetired;

    manager.destroy();

    expect(offModeChange).toHaveBeenCalled();
    expect(offLayerRetired).toHaveBeenCalled();
    expect(map.off).toHaveBeenCalledWith("unload", expect.any(Function));
  });
});

describe("MeasureManager — destroy finalization", () => {
  it("reports the step that threw and still detaches the map click", () => {
    const { manager, map } = makeLabelManager();
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});
    const off = map.off as ReturnType<typeof vi.fn>;
    off.mockImplementation((event: string) => {
      if (event === "unload") throw new Error("unload bound elsewhere");
    });

    expect(() => manager.destroy()).not.toThrow();

    // `detach-unload` is the fourth step; the click detach is the last one.
    expect(off).toHaveBeenCalledWith("click", expect.any(Function));
    expect(warn).toHaveBeenCalledWith(
      'destroy step "detach-unload" threw',
      expect.any(Error),
    );
  });

  it("a failing clear still drains the handles and names the one that failed", () => {
    const { manager } = makeLabelManager();
    const warn = vi.spyOn(manager.log, "warn").mockImplementation(() => {});
    const disposed = vi.fn();
    const handles = manager.editHandles as Map<string, unknown>;
    handles.set("bad", {
      dispose: () => {
        throw new Error("handle stuck");
      },
      toggleDrag: vi.fn(),
      closeOverlay: vi.fn(),
    });
    handles.set("good", {
      dispose: disposed,
      toggleDrag: vi.fn(),
      closeOverlay: vi.fn(),
    });
    vi.spyOn(manager.layers, "clearLayers").mockImplementation(() => {
      throw new Error("clear failed");
    });

    expect(() => manager.destroy()).not.toThrow();

    expect(disposed).toHaveBeenCalledTimes(1);
    expect(handles.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      'clearTransientState step "clear-layers" threw',
      expect.any(Error),
    );
    // The handle-level failure is isolated, so it never reaches the outer
    // step — disposeAllHandles must report it itself or it evaporates.
    expect(warn).toHaveBeenCalledWith(
      'disposeAllHandles step "handle:bad" threw',
      expect.any(Error),
    );
  });
});
