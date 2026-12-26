import { makeManager } from "./fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import { openExportBoundsRecord } from "#control/ExportControl/persistence.js";

vi.mock("#platform/locale.js", async () => {
  const real = await vi.importActual("#platform/locale.js");
  const TABLES: Record<string, string> = {
    hint_restore: "Restored saved crop area",
    hint_locked: "Locked: resize with the handles",
    hint_unlocked: "Resize the crop area",
    status_exporting: "Exporting map...",
    status_progress: "Exporting map... ({pct}%)",
    status_success: "Export successful",
  };
  return {
    ...real,
    createScopedTranslator: (_config: { name: string }) => (key: string) =>
      TABLES[key] ?? key,
  };
});

vi.mock("#core/lifecycle/mode.js", async () => {
  const real = (await vi.importActual("#core/lifecycle/mode.js")) as Record<
    string,
    unknown
  >;
  const { createGuardOnlyModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return {
    ...real,
    guardBlocked: createGuardOnlyModeMocks().guardBlocked,
  };
});

// Persistence tests drive restoreFromSavedBounds via nextFrame (requestAnimationFrame),
// which doesn't tick under jsdom by default. Replacing nextFrame with an identity
// function runs the callback synchronously so assertions are deterministic.
const throttleMocks = vi.hoisted(() => {
  const callbacks: Array<() => void> = [];
  return { callbacks };
});

vi.mock("#platform/throttle.js", async () => {
  const real = await vi.importActual("#platform/throttle.js");
  return {
    ...real,
    nextFrame: (fn: () => void) => {
      throttleMocks.callbacks.push(fn);
      return () => {};
    },
  };
});

// geotiff bundles web-worker which cannot initialize under vitest --pool=threads.
vi.mock("geotiff", () => ({
  writeArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
}));
vi.mock("pako", async () => vi.importActual("pako"));

describe("persistenceMethods — loadSavedBounds guards", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  /** Seed one stored envelope. The kernel reads once when the manager mounts,
   *  so a test seeds before makeManager(). */
  const seed = (data: unknown, version: number = CONST.STORAGE.VERSION) =>
    window.localStorage.setItem(CONST.STORAGE.KEY, JSON.stringify({ version, data }));

  it("loadSavedBounds returns early when storage is empty", () => {
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds returns early when saved record has no nw", () => {
    seed({ se: { lat: 40, lng: 60 } });
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds returns early when saved record has no se", () => {
    seed({ nw: { lat: 50, lng: 50 } });
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds rejects a saved record whose lat is out of bounds", () => {
    seed({ nw: { lat: 120, lng: 100 }, se: { lat: 100, lng: 110 } });
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    // 120 exceeds ±90 lat cap; the codec refuses the slice.
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds rejects a saved record whose lng is out of bounds", () => {
    seed({ nw: { lat: 20, lng: -200 }, se: { lat: 10, lng: -190 } });
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    // -200 exceeds ±180 lng cap; the codec refuses the slice.
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds skips records that do not overlap the current map view", () => {
    seed({ nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } });
    const manager = makeManager();
    manager.savedBounds = {
      nw: { lat: 50, lng: 50 },
      se: { lat: 40, lng: 60 },
    };
    // Shift the mocked map's viewport to the southern hemisphere; the saved
    // northern bounds now fail the overlap check while still passing lat/lng.
    (manager.map as any).getBounds = () => ({
      getSouth: () => -90,
      getNorth: () => -50,
      getEast: () => 180,
      getWest: () => -180,
    });
    manager.loadSavedBounds();
    expect(manager.savedBounds!.nw.lat).toBe(50);
  });

  it("loadSavedBounds discards a pre-envelope flat record", () => {
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({ nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } }),
    );
    const manager = makeManager();
    manager.savedBounds = null;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toBeNull();
  });

  it("loadSavedBounds discards an older-version envelope record", () => {
    seed(
      { nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } },
      CONST.STORAGE.VERSION - 1,
    );
    const manager = makeManager();
    manager.savedBounds = null;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toBeNull();
  });

  it("loadSavedBounds accepts a record with valid lat/lng overlapping the map", () => {
    seed({ nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } });
    const manager = makeManager();
    manager.savedBounds = null;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toEqual({
      nw: { lat: 20, lng: 100 },
      se: { lat: 10, lng: 110 },
    });
  });

  it.each([
    ["an array payload", [{ nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } }]],
    ["a corner that is not an object", { nw: 5, se: { lat: 10, lng: 110 } }],
    ["a null corner", { nw: null, se: { lat: 10, lng: 110 } }],
    ["a non-number lat", { nw: { lat: "20", lng: 100 }, se: { lat: 10, lng: 110 } }],
  ])("loadSavedBounds discards %s", (_label, payload) => {
    seed(payload);
    const manager = makeManager();
    manager.savedBounds = null;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toBeNull();
  });

  it("loadSavedBounds discards a non-finite coordinate a hand-edited payload can hold", () => {
    // JSON has no Infinity literal, but an overflowing number parses to one.
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      `{"version":${CONST.STORAGE.VERSION},"data":{"nw":{"lat":20,"lng":100},"se":{"lat":10,"lng":1e999}}}`,
    );
    const manager = makeManager();
    manager.savedBounds = null;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toBeNull();
  });

  it.each([
    [
      "south of the viewport",
      {
        getSouth: () => 25,
        getNorth: () => 90,
        getEast: () => 180,
        getWest: () => -180,
      },
    ],
    [
      "east of the viewport",
      {
        getSouth: () => -90,
        getNorth: () => 90,
        getEast: () => 99,
        getWest: () => -180,
      },
    ],
    [
      "west of the viewport",
      {
        getSouth: () => -90,
        getNorth: () => 90,
        getEast: () => 180,
        getWest: () => 115,
      },
    ],
  ])("loadSavedBounds discards a record entirely %s", (_label, viewport) => {
    seed({ nw: { lat: 20, lng: 100 }, se: { lat: 10, lng: 110 } });
    const manager = makeManager();
    manager.savedBounds = null;
    (manager.map as any).getBounds = () => viewport;
    manager.loadSavedBounds();
    expect(manager.savedBounds).toBeNull();
  });
});

describe("persistenceMethods — saveBounds", () => {
  it("saveBounds persists the geo bounds under the component's storage key", () => {
    const manager = makeManager();
    manager.saveBounds({
      nw: { lat: 26.1, lng: 119.2 },
      se: { lat: 26.0, lng: 119.4 },
    });
    expect(JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!)).toEqual({
      version: CONST.STORAGE.VERSION,
      data: {
        nw: { lat: 26.1, lng: 119.2 },
        se: { lat: 26.0, lng: 119.4 },
      },
    });
  });
});

describe("export-rectangle record ownership", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("shares one record per map and releases it only with the last owner", () => {
    const map = { getContainer: () => ({ id: "export-shared" }) } as never;
    const nw = { lat: 26.1, lng: 119.2 };
    const se = { lat: 26.0, lng: 119.4 };
    const first = openExportBoundsRecord(map, "ExportControl");
    const second = openExportBoundsRecord(map, "ExportControl");
    first.write({ nw, se });
    // The second instance reads the same authority, not a private copy.
    expect(second.read()).toEqual({ nw, se });
    first.dispose();
    // Still registered: the surviving owner keeps writing.
    second.write({ nw: { lat: 27, lng: 120 }, se: { lat: 26, lng: 121 } });
    second.dispose();
    // The last owner released the codec; a remount parses the stored slice.
    const third = openExportBoundsRecord(map, "ExportControl");
    expect(third.read()).toEqual({
      nw: { lat: 27, lng: 120 },
      se: { lat: 26, lng: 121 },
    });
    third.dispose();
  });

  it("flushes and releases the record on dispose", () => {
    const map = { getContainer: () => ({ id: "export-dispose" }) } as never;
    const nw = { lat: 26.1, lng: 119.2 };
    const se = { lat: 26.0, lng: 119.4 };
    const record = openExportBoundsRecord(map, "ExportControl");
    record.write({ nw, se });
    record.dispose();
    // The write is durable and the registration is gone: a fresh capability
    // parses the stored slice instead of reading a leaked in-memory owner.
    expect(JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!)).toMatchObject({
      version: CONST.STORAGE.VERSION,
      data: { nw, se },
    });
    const reopened = openExportBoundsRecord(map, "ExportControl");
    expect(reopened.read()).toEqual({ nw, se });
    reopened.dispose();
  });
});

describe("persistenceMethods — disposeSavedBounds", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("flushes and releases the manager's capability", () => {
    const manager = makeManager();
    const nw = { lat: 26.1, lng: 119.2 };
    const se = { lat: 26.0, lng: 119.4 };
    manager.saveBounds({ nw, se });
    manager.disposeSavedBounds();
    // The write is durable and the registration is gone: a fresh capability
    // parses the stored slice instead of reading a leaked in-memory owner.
    expect(JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!)).toEqual({
      version: CONST.STORAGE.VERSION,
      data: { nw, se },
    });
    const reopened = openExportBoundsRecord(manager.map, "ExportControl");
    expect(reopened.read()).toEqual({ nw, se });
    reopened.dispose();
  });
});

describe("persistenceMethods — restoreFromSavedBounds", () => {
  let manager: any;

  beforeEach(() => {
    manager = makeManager();
    throttleMocks.callbacks.length = 0;
  });

  it("shows the crop box and schedules the saved-geo apply for the next frame", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: false,
      box: document.createElement("div"),
      geoBounds: null,
    };
    manager.savedBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    manager.restoreFromSavedBounds();
    expect(manager.showCropBox).toHaveBeenCalledTimes(1);
    expect(throttleMocks.callbacks.length).toBe(1);
  });

  it("skips applying saved geo bounds when the crop state is missing", () => {
    manager.cropState = null;
    manager.savedBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    manager.restoreFromSavedBounds();
    // Running the scheduled frame is the real guard: no crop state means the
    // callback returns before touching anything.
    throttleMocks.callbacks[0]();
    expect(manager.lockCropBox).not.toHaveBeenCalled();
  });

  it("skips applying saved geo bounds when the crop state is already locked", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: true,
      box: document.createElement("div"),
      geoBounds: null,
    };
    manager.savedBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    manager.restoreFromSavedBounds();
    throttleMocks.callbacks[0]();
    expect(manager.lockCropBox).not.toHaveBeenCalled();
  });

  it("skips applying saved geo bounds when no saved bounds are present", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: false,
      box: document.createElement("div"),
      geoBounds: null,
    };
    manager.savedBounds = null;
    manager.restoreFromSavedBounds();
    throttleMocks.callbacks[0]();
    expect(manager.lockCropBox).not.toHaveBeenCalled();
  });

  it("locks the crop box, records saved geo bounds, and shows the restore hint on the happy path", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: false,
      box: document.createElement("div"),
      geoBounds: null,
    };
    manager.savedBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    manager.restoreFromSavedBounds();
    expect(throttleMocks.callbacks.length).toBe(1);
    expect(manager.cropState!.savedGeoBounds).toBeUndefined();

    throttleMocks.callbacks[0]();

    expect(manager.cropState!.savedGeoBounds).toEqual({
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    });
    expect(manager.lockCropBox).toHaveBeenCalledWith(true);
    // restoreFromSavedBounds reads the IIFE free variable `map` (window.map in
    // tests), not the manager instance's map — the hint routes through the
    // per-map HintManager attached there, not this.map.foliplus.
    expect(window.map.foliplus!.hint.set).toHaveBeenCalledWith(
      "ExportControl",
      "restore",
      expect.any(String),
      { duration: expect.any(Number) },
    );
  });
});

describe("persistenceMethods — onMapChange", () => {
  let manager: any;

  beforeEach(() => {
    manager = makeManager();
  });

  it("onMapChange returns early when the crop state is missing", () => {
    manager.cropState = null;
    expect(() => manager.onMapChange()).not.toThrow();
    expect(manager.updateBoxStyle).not.toHaveBeenCalled();
  });

  it("onMapChange returns early when the crop is unlocked", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: false,
      box: document.createElement("div"),
      geoBounds: null,
    };
    manager.onMapChange();
    expect(manager.updateBoxStyle).not.toHaveBeenCalled();
  });

  it("onMapChange recomputes the rect from geo bounds and re-checks the pixel limit", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: true,
      box: document.createElement("div"),
      geoBounds: {
        nw: { lat: 41.0, lng: -75.0 },
        se: { lat: 40.0, lng: -74.0 },
      },
    };
    const checkPixelLimit = vi.spyOn(manager, "checkPixelLimit");
    manager.onMapChange();
    expect(manager.updateBoxStyle).toHaveBeenCalled();
    expect(manager.cropState!.rect.width).toBeGreaterThan(0);
    expect(checkPixelLimit).toHaveBeenCalledWith(manager.cropState!.rect);
    expect(manager.showHintWithInfo).toHaveBeenCalled();
  });

  it("onMapChange with skipHint=true suppresses the size hint update", () => {
    manager.cropState = {
      rect: { left: 10, top: 10, width: 100, height: 100 },
      locked: true,
      box: document.createElement("div"),
      geoBounds: {
        nw: { lat: 41.0, lng: -75.0 },
        se: { lat: 40.0, lng: -74.0 },
      },
    };
    manager.onMapChange(true);
    expect(manager.showHintWithInfo).not.toHaveBeenCalled();
  });
});

describe("persistenceMethods — lockMap / unlockMap", () => {
  let manager: any;

  beforeEach(() => {
    manager = makeManager();
  });

  it("lockMap disables every interaction mode on the map", () => {
    manager.lockMap();
    expect(manager.map.dragging.disable).toHaveBeenCalled();
    expect(manager.map.scrollWheelZoom.disable).toHaveBeenCalled();
    expect(manager.map.doubleClickZoom.disable).toHaveBeenCalled();
    expect(manager.map.boxZoom.disable).toHaveBeenCalled();
    expect(manager.map.keyboard.disable).toHaveBeenCalled();
    expect(manager.map.touchZoom.disable).toHaveBeenCalled();
  });

  it("unlockMap after a lock re-enables every interaction mode on the map", () => {
    // Unlock only restores what a preceding lock recorded; an unlock with
    // no lock is a no-op (covered per-state in the A6 block below). The
    // fixture handlers all start enabled, so this lock/unlock pair must
    // hand every handler back enabled.
    manager.lockMap();
    manager.unlockMap();
    expect(manager.map.dragging.enable).toHaveBeenCalled();
    expect(manager.map.scrollWheelZoom.enable).toHaveBeenCalled();
    expect(manager.map.doubleClickZoom.enable).toHaveBeenCalled();
    expect(manager.map.boxZoom.enable).toHaveBeenCalled();
    expect(manager.map.keyboard.enable).toHaveBeenCalled();
    expect(manager.map.touchZoom.enable).toHaveBeenCalled();
  });

  it("lockMap returns early when the map reference is missing", () => {
    (manager as any).map = null;
    expect(() => manager.lockMap()).not.toThrow();
  });

  it("unlockMap returns early when the map reference is missing", () => {
    (manager as any).map = null;
    expect(() => manager.unlockMap()).not.toThrow();
  });
});

// A6 record-restore: the handlers are shared Leaflet state, not this control's
// own. A user (or another control) may have scrollWheelZoom off before an
// export starts; lock/unlock must hand back exactly what it took, per handler.
// These fakes model the real Leaflet handler contract (enabled()/enable()/
// disable()) instead of counting vi.fn calls, so a blind enable/disable in
// either direction goes red.
describe("persistenceMethods — lockMap/unlockMap record-restore (A6)", () => {
  const HANDLERS = [
    "dragging",
    "scrollWheelZoom",
    "doubleClickZoom",
    "boxZoom",
    "keyboard",
    "touchZoom",
  ] as const;

  const makeHandler = (initiallyEnabled: boolean) => {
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

  const HANDLER_STATES = [true, false, true, false, true, false] as const;

  let manager: any;

  beforeEach(() => {
    manager = makeManager();
    HANDLERS.forEach((name, i) => {
      (manager.map as any)[name] = makeHandler(HANDLER_STATES[i]);
    });
  });

  const expectStates = (wanted: readonly boolean[]) => {
    HANDLERS.forEach((name, i) => {
      expect((manager.map as any)[name].isEnabled(), name).toBe(wanted[i]);
    });
  };

  it("lock disables every handler and unlock restores each recorded state", () => {
    manager.lockMap();
    expectStates([false, false, false, false, false, false]);
    manager.unlockMap();
    expectStates(HANDLER_STATES);
  });

  it("a second lock does not overwrite the recorded state with the locked state", () => {
    manager.lockMap();
    manager.lockMap();
    manager.unlockMap();
    expectStates(HANDLER_STATES);
  });

  it("repeat unlock and unlock-without-lock leave the recorded state alone", () => {
    manager.unlockMap();
    expectStates(HANDLER_STATES);
    manager.lockMap();
    manager.unlockMap();
    manager.unlockMap();
    expectStates(HANDLER_STATES);
  });

  it("a missing optional handler is tolerated and the rest still restore", () => {
    delete (manager.map as any).touchZoom;
    delete (manager.map as any).boxZoom;
    manager.lockMap();
    // Only the surviving handlers are asserted while locked; the deleted
    // ones have no state to read back.
    expect((manager.map as any).dragging.isEnabled()).toBe(false);
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    expect((manager.map as any).doubleClickZoom.isEnabled()).toBe(false);
    expect((manager.map as any).keyboard.isEnabled()).toBe(false);
    manager.unlockMap();
    expect((manager.map as any).dragging.isEnabled()).toBe(true);
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    expect((manager.map as any).doubleClickZoom.isEnabled()).toBe(true);
    expect((manager.map as any).keyboard.isEnabled()).toBe(true);
  });

  it("abortExport mid-export restores the recorded state, and a repeat abort stays put", () => {
    manager.setExportPhase("exporting");
    manager.lockMap();
    manager.abortExport();
    expectStates(HANDLER_STATES);
    manager.abortExport();
    expectStates(HANDLER_STATES);
  });

  it("a handler without enabled() is treated as enabled (legacy double contract)", () => {
    // Real Leaflet handlers always expose enabled(), but older doubles (and
    // any wrapper handler) may not. Lock must still record them (as
    // enabled, matching the pre-record blind-enable behaviour) and unlock
    // must hand them back enabled; a recorded-disabled handler that was
    // externally re-enabled mid-lock is put back to disabled only when it
    // can report its state — without enabled() there is nothing to read,
    // so the disable branch is skipped rather than guessed.
    const bare = (initiallyOn: boolean) => {
      let on = initiallyOn;
      return {
        enable: vi.fn(() => {
          on = true;
        }),
        disable: vi.fn(() => {
          on = false;
        }),
        isEnabled: () => on,
      };
    };
    const bareHandlers = HANDLERS.map(() => bare(true));
    HANDLERS.forEach((name, i) => {
      (manager.map as any)[name] = bareHandlers[i];
    });
    manager.lockMap();
    HANDLERS.forEach((name, i) => {
      expect(bareHandlers[i].isEnabled(), name).toBe(false);
    });
    manager.unlockMap();
    HANDLERS.forEach((name, i) => {
      expect(bareHandlers[i].isEnabled(), name).toBe(true);
    });

    // Recorded-disabled + externally re-enabled mid-lock + no enabled():
    // unlock leaves the handler as found now (enable() is the recorded
    // direction only for recorded-enabled) — the state is not guessable.
    (manager.map as any).scrollWheelZoom = bareHandlers[1];
    bareHandlers[1].disable();
    manager.lockMap();
    bareHandlers[1].enable();
    manager.unlockMap();
    expect(bareHandlers[1].isEnabled()).toBe(true);
  });

  it("unlock puts back a recorded-disabled handler that was externally re-enabled mid-lock", () => {
    // The recorded state is authoritative when the handler can report
    // itself: an external change between lock and unlock must not leak
    // into the restored map.
    manager.lockMap();
    (manager.map as any).scrollWheelZoom.enable();
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(true);
    manager.unlockMap();
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    expect((manager.map as any).dragging.isEnabled()).toBe(true);
  });

  it("unlock leaves a recorded-disabled handler disabled when it still reports disabled", () => {
    // The other arm of the same restore condition: no external change,
    // the handler still reports disabled at unlock, and unlock must not
    // touch it (no blind enable, and no redundant disable call needed to
    // reach the already-correct state).
    manager.lockMap();
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    manager.unlockMap();
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    expect((manager.map as any).scrollWheelZoom.disable).toHaveBeenCalledTimes(1);
  });

  it("a handler removed between lock and unlock is skipped on restore", () => {
    manager.lockMap();
    delete (manager.map as any).touchZoom;
    manager.unlockMap();
    expect((manager.map as any).dragging.isEnabled()).toBe(true);
    expect((manager.map as any).scrollWheelZoom.isEnabled()).toBe(false);
    expect((manager.map as any).keyboard.isEnabled()).toBe(true);
    // The record was consumed: reinstalling the handler and unlocking
    // again must not resurrect the stale record.
    (manager.map as any).touchZoom = makeHandler(false);
    manager.unlockMap();
    expect((manager.map as any).touchZoom.isEnabled()).toBe(false);
  });
});
