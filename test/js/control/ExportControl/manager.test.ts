import { makeManager, makeMapMock } from "./fixture.js";
import { readFileSync } from "fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureHint } from "#core/overlay/index.js";
import * as downloadMod from "#platform/download.js";
import { ExportManager } from "#control/ExportControl/manager.js";
import { ExportRenderer } from "#control/ExportControl/renderer/index.js";

// Hoistable mock for guardBlocked — allows per-test override to exercise the
// blocked-path in doExport() without affecting the real ensureModes/ModeManager
// that the interaction-lock tests depend on.
const modeMocks = vi.hoisted(() => ({
  guardBlocked: vi.fn(() => false),
}));

// T is module-level and frozen at import — CONFIG there is an esbuild
// compile-time literal, not window.CONFIG, so no per-test locale_tables can
// change it.  Substitute the two progress strings and pass everything else
// through unchanged (CONFIG.name is "SearchControl" here, from setup.ts).
vi.mock("#platform/locale.js", async () => {
  const real = await vi.importActual("#platform/locale.js");
  const TABLES: Record<string, string> = {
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
  return {
    ...real,
    guardBlocked: modeMocks.guardBlocked,
  };
});

// geotiff bundles web-worker which cannot initialize under vitest's --pool=threads.
// Mock geotiff (never loaded) but pass through pako (no web-worker dependency)
// via vi.importActual so the compression round-trip test uses the real lib.
vi.mock("geotiff", () => ({
  writeArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
}));
vi.mock("pako", async () => vi.importActual("pako"));

function setCropState(
  manager: ExportManager,
  rect = { left: 10, top: 10, width: 100, height: 100 },
) {
  const box = document.createElement("div");
  manager.cropState = {
    rect,
    locked: false,
    box,
    overlay: box,
    actions: box,
    geoBounds: undefined,
  };
}

describe("ExportManager — onKeyDown", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
  });

  it("Escape with unlocked crop box calls removeCropBox", () => {
    manager.onKeyDown({ key: "Escape" } as KeyboardEvent);
    expect(manager.removeCropBox).toHaveBeenCalled();
  });

  it("Escape with locked crop box calls unlockCropBox", () => {
    manager.cropState!.locked = true;
    manager.onKeyDown({ key: "Escape" } as KeyboardEvent);
    expect(manager.unlockCropBox).toHaveBeenCalled();
  });

  it("Enter with unlocked crop box calls lockCropBox", () => {
    manager.onKeyDown({ key: "Enter" } as KeyboardEvent);
    expect(manager.lockCropBox).toHaveBeenCalled();
  });

  it("Enter with locked crop box calls doExport", () => {
    manager.cropState!.locked = true;
    manager.doExport = vi.fn();
    manager.onKeyDown({ key: "Enter" } as KeyboardEvent);
    expect(manager.doExport).toHaveBeenCalled();
  });
});

describe("ExportManager — shortcut routing (R + arrows)", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
    manager.resetCropBox = vi.fn();
    manager.nudgeCropBox = vi.fn();
  });

  it("R routes to resetCropBox when unlocked", () => {
    manager.onKeyDown({ key: "r" } as KeyboardEvent);
    expect(manager.resetCropBox).toHaveBeenCalledTimes(1);
    manager.onKeyDown({ key: "R" } as KeyboardEvent);
    expect(manager.resetCropBox).toHaveBeenCalledTimes(2);
    expect(manager.nudgeCropBox).not.toHaveBeenCalled();
  });

  it("R is ignored when locked", () => {
    manager.cropState!.locked = true;
    manager.onKeyDown({ key: "r" } as KeyboardEvent);
    expect(manager.resetCropBox).not.toHaveBeenCalled();
  });

  it("arrow keys route to the smooth-nudge loop when unlocked", () => {
    // Arrow keydown starts a rafLoop-based smooth-nudge (nudgeStart), not a
    // one-off nudgeCropBox call. Each press stop()s any previous loop and
    // starts a new one for the new direction, so nudgeLoop ends up defined
    // after the last press and a new loop was created on each of the four.
    // Inject a no-op scheduler so the loop only runs its sync first frame
    // and nudgeLoop can be inspected deterministically.
    const m2 = makeManager();
    setCropState(m2);
    // Patch the rafLoop handle so each keydown is observable: nudgeLoop is
    // created fresh on each press (nudgeStop clears the previous one first).
    m2.onKeyDown({ key: "ArrowLeft" } as KeyboardEvent);
    expect((m2 as any).nudgeLoop).toBeDefined();
    // Each subsequent press stop()s the prior loop then starts a new one;
    // the box receives a nudge on the sync first frame of each.
    m2.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    m2.onKeyDown({ key: "ArrowUp" } as KeyboardEvent);
    m2.onKeyDown({ key: "ArrowDown" } as KeyboardEvent);
    expect((m2 as any).nudgeLoop).toBeDefined();
  });

  it("arrow keys are ignored when locked", () => {
    manager.cropState!.locked = true;
    manager.onKeyDown({ key: "ArrowLeft" } as KeyboardEvent);
    expect((manager as any).nudgeLoop).toBeUndefined();
  });

  it("R and arrows are no-ops without a crop box", () => {
    manager.cropState = null;
    manager.onKeyDown({ key: "r" } as KeyboardEvent);
    manager.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect(manager.resetCropBox).not.toHaveBeenCalled();
    expect((manager as any).nudgeLoop).toBeUndefined();
  });

  it("unrecognized keys are ignored", () => {
    manager.onKeyDown({ key: "a" } as KeyboardEvent);
    manager.onKeyDown({ key: " " } as KeyboardEvent);
    expect(manager.resetCropBox).not.toHaveBeenCalled();
    expect((manager as any).nudgeLoop).toBeUndefined();
  });

  it("R stops a running nudge loop and resets the box", () => {
    const m3 = makeManager();
    setCropState(m3);
    const resetSpy = vi.fn();
    m3.resetCropBox = resetSpy;
    m3.onKeyDown({ key: "ArrowRight" } as KeyboardEvent);
    expect((m3 as any).nudgeLoop).toBeDefined();
    // Press R while the loop is still running. The loop must be killed so
    // the box stays at the reset position instead of being shoved off by a
    // still-ticking rafLoop.
    m3.onKeyDown({ key: "R" } as KeyboardEvent);
    expect((m3 as any).nudgeLoop).toBeUndefined();
    expect(resetSpy).toHaveBeenCalled();
  });
});

describe("ExportManager — shortcut lifecycle", () => {
  let manager: ExportManager;
  let container: HTMLElement;

  beforeEach(() => {
    manager = makeManager();
    // Ensure the map container is in the document so focus-based container
    // containment checks (s.container.contains(document.activeElement)) work.
    container = manager.map.getContainer();
    container.tabIndex = 0; // <div> needs tabindex to be focusable in jsdom
    document.body.appendChild(container);
    // Restore real removeCropBox so registerShortcuts → unregisterShortcuts
    // (which internally calls removeCropBox) does not hit a no-op stub.
    manager.removeCropBox = () => {
      manager.cropState = null;
    };
    setCropState(manager);
  });

  afterEach(() => {
    if (container && document.body.contains(container)) {
      document.body.removeChild(container);
    }
  });

  it("starts with no interactionCleanup", () => {
    expect(manager.interactionCleanup).toBeUndefined();
  });

  it("unregisterShortcuts is a no-op when no shortcuts were registered", () => {
    // Covers the `this.interactionCleanup?.()` branch where interactionCleanup
    // is undefined — calling unregister without a prior register must not throw.
    expect(manager.interactionCleanup).toBeUndefined();
    expect(() => manager.unregisterShortcuts()).not.toThrow();
    expect(manager.interactionCleanup).toBeUndefined();
  });

  it("registerShortcuts stores cleanup in interactionCleanup", () => {
    manager.registerShortcuts();
    expect(typeof manager.interactionCleanup).toBe("function");
  });

  it("unregisterShortcuts clears interactionCleanup", () => {
    manager.registerShortcuts();
    manager.unregisterShortcuts();
    expect(manager.interactionCleanup).toBeUndefined();
  });

  it("unregisterShortcuts after registerShortcuts prevents Enter from firing", () => {
    manager.registerShortcuts();
    expect(manager.interactionCleanup).toBeTypeOf("function");

    // Fire Enter while map container has focus — should reach onKeyDown
    manager.map.getContainer().focus();
    const keydown = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    document.dispatchEvent(keydown);
    expect(manager.lockCropBox).toHaveBeenCalled();
    vi.mocked(manager.lockCropBox).mockReset();

    manager.unregisterShortcuts();
    expect(manager.interactionCleanup).toBeUndefined();

    // Same Enter after cleanup — should NOT reach onKeyDown
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(manager.lockCropBox).not.toHaveBeenCalled();
  });

  it("Enter reaches onKeyDown before cleanup, then suppressed after cleanup", () => {
    manager.registerShortcuts();

    manager.map.getContainer().focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(manager.lockCropBox).toHaveBeenCalledTimes(1);
    vi.mocked(manager.lockCropBox).mockReset();

    manager.unregisterShortcuts();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(manager.lockCropBox).not.toHaveBeenCalled();
  });

  it("unregisterShortcuts prevents Escape from firing", () => {
    manager.registerShortcuts();

    // Escape is global (no container required) — fires anywhere
    let escapeCalled = false;
    manager.removeCropBox = () => {
      escapeCalled = true;
      manager.cropState = null;
    };

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(escapeCalled).toBe(true);

    escapeCalled = false;
    setCropState(manager);
    manager.registerShortcuts();
    manager.unregisterShortcuts();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(escapeCalled).toBe(false);
  });

  it("re-registering shortcuts after cleanup restores Enter handler", () => {
    manager.registerShortcuts();
    manager.unregisterShortcuts();

    // After cleanup, cropState is null — re-set it
    setCropState(manager);

    manager.registerShortcuts();
    expect(typeof manager.interactionCleanup).toBe("function");

    manager.map.getContainer().focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(manager.lockCropBox).toHaveBeenCalledTimes(1);
    vi.mocked(manager.lockCropBox).mockReset();

    manager.unregisterShortcuts();
    expect(manager.interactionCleanup).toBeUndefined();
  });
});

describe("ExportManager — hint lifecycle", () => {
  // The crop-box size/limit hints are PERSIST (duration 0 sets no timer), so
  // nothing clears them on its own. Before this, they stayed on screen through
  // the whole export and outlived it — a stale "100 × 100 px" label under the
  // "exporting…" spinner.
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
    manager.showGlobalHint = vi.fn();
  });

  it("doExport clears the crop-box hints before exporting", () => {
    // Install the per-map HintManager first: ensureHint() is what puts
    // showHint/hideHint on map.foliplus, so reading it before that is undefined.
    ensureHint(manager.map);
    const hideHint = vi.spyOn(manager.map.foliplus!.hint, "clear");
    manager.map.foliplus!.hint.set(CONFIG.name, "size", "100 × 100 px", {
      duration: 0,
    });
    manager.map.foliplus!.hint.set(CONFIG.name, "limit", "too large", {
      duration: 0,
    });

    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = vi.fn(cb => cb(new Blob(["fake"])));

    try {
      manager.doExport();
      expect(hideHint).toHaveBeenCalledWith(CONFIG.name, "size");
      expect(hideHint).toHaveBeenCalledWith(CONFIG.name, "limit");
      expect(hideHint).not.toHaveBeenCalledWith(CONFIG.name);
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      hideHint.mockRestore();
    }
  });

  it("clears the crop-box hints when the pixel limit aborts the export", () => {
    // Install the per-map HintManager first: ensureHint() is what puts
    // showHint/hideHint on map.foliplus, so reading it before that is undefined.
    ensureHint(manager.map);
    const hideHint = vi.spyOn(manager.map.foliplus!.hint, "clear");
    manager.map.foliplus!.hint.set(CONFIG.name, "size", "100 × 100 px", {
      duration: 0,
    });
    manager.map.foliplus!.hint.set(CONFIG.name, "limit", "too large", {
      duration: 0,
    });
    manager.cropState!.rect = { left: 0, top: 0, width: 1000, height: 1000 };
    // CONFIG.max_pixels is captured by const.ts at import time, so it cannot be
    // set per-test here — set the flag checkPixelLimit() normally produces.
    manager.pixelOverLimit = true;

    try {
      manager.doExport();
      // An aborted export must not wedge the button, and must clear the whole
      // component's hints rather than just the two subkeys.
      expect(manager.isExporting).toBe(false);
      expect(hideHint).toHaveBeenCalledWith(CONFIG.name);
    } finally {
      manager.pixelOverLimit = false;
      hideHint.mockRestore();
    }
  });

  it("unlocks the map when the pixel limit aborts the export", () => {
    // doExport() calls lockMap() before the pixel-limit check, so an abort
    // that only ends the export state would leave dragging/zoom disabled with
    // the overlay long gone — the map looks broken and doesn't tell you why.
    manager.cropState!.rect = { left: 0, top: 0, width: 1000, height: 1000 };
    manager.pixelOverLimit = true;
    const unlockMap = vi.spyOn(manager, "unlockMap");

    try {
      manager.doExport();
      expect(unlockMap).toHaveBeenCalledTimes(1);
    } finally {
      manager.pixelOverLimit = false;
      unlockMap.mockRestore();
    }
  });
});

describe("ExportManager — export progress", () => {
  let manager: ExportManager;

  beforeEach(() => {
    // The {pct} string comes from the locale mock at the top of this file.
    window.CONFIG = {
      ...window.CONFIG,
      name: "ExportControl",
      timeout: 7500,
    };
    manager = new ExportManager(makeMapMock());
    manager.showCropBox = vi.fn();
    manager.lockCropBox = vi.fn();
    manager.unlockCropBox = vi.fn();
    manager.removeCropBox = vi.fn();
    manager.updateBoxStyle = vi.fn();
    manager.showHintWithInfo = vi.fn();
    manager.showGlobalHint = vi.fn();
    setCropState(manager);
    manager.pixelOverLimit = false;
    // jsdom's clientWidth/clientHeight are accessors on HTMLElement — a plain
    // assignment would throw.  doExport only reads them for needsBigger, so
    // define the values directly.
    Object.defineProperty(manager.mapContainer, "clientWidth", { value: 800 });
    Object.defineProperty(manager.mapContainer, "clientHeight", { value: 600 });
  });

  it("doExport forwards an onProgress callback to doRender", () => {
    manager.doRender = vi.fn();
    manager.doExport();

    const args = vi.mocked(manager.doRender).mock.calls[0];
    expect(args.length).toBe(5);
    expect(args[0]).toEqual(manager.cropState!.rect);
    expect(args[4]).toBeTypeOf("function");
  });

  it("onProgress re-renders the persistent hint with the percentage", () => {
    manager.doRender = vi.fn();
    manager.doExport();

    vi.mocked(manager.doRender).mock.calls[0][4]!(42);

    expect(manager.showGlobalHint).toHaveBeenCalledWith(
      expect.stringContaining("42%"),
      0, // HINT_DURATION.PERSIST
      true,
    );
  });

  it("onProgress works through enlargeAndRender for over-size crops", () => {
    manager.cropState!.rect = { left: 1000, top: 1000, width: 500, height: 500 };
    manager.cropState!.geoBounds = {
      nw: { lat: 26.1, lng: 119.2 },
      se: { lat: 26.0, lng: 119.4 },
    };
    manager.enlargeAndRender = vi.fn();
    manager.doRender = vi.fn(() => Promise.resolve());

    manager.doExport();

    expect(manager.enlargeAndRender).toHaveBeenCalledTimes(1);
    const args = vi.mocked(manager.enlargeAndRender).mock.calls[0];
    expect(args.slice(4)).toEqual([800, 600, expect.any(Function)]);
    args[6]!(77);
    expect(manager.showGlobalHint).toHaveBeenCalledWith(
      expect.stringContaining("77%"),
      0,
      true,
    );
  });

  it("enlargeAndRender defers the render past a frame and restores the map after", async () => {
    // The container is resized and the view is re-centered before the render,
    // but the render itself has to wait a frame so the browser applies the new
    // layout first — otherwise it measures the old size.  The callback also
    // owns the restore, so a failed render still puts the map back.
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      rafQueue.push(cb);
      return 1;
    });
    const origLatLngBounds = (window.L as any).latLngBounds;
    (window.L as any).latLngBounds = () => ({ getCenter: () => ({ lat: 0, lng: 0 }) });
    const setView = vi.fn();
    const invalidateSize = vi.fn();
    manager.map.getCenter = () => ({ lat: 26.08, lng: 119.3 });
    manager.map.getZoom = () => 2;
    manager.map.options = { zoomAnimation: true };
    manager.map.invalidateSize = invalidateSize;
    manager.map.setView = setView;
    const doRender = vi.fn<ExportManager["doRender"]>();
    doRender.mockResolvedValue(undefined);
    manager.doRender = doRender;

    manager.enlargeAndRender(
      { left: 1000, top: 1000, width: 500, height: 500 },
      1,
      undefined,
      { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
      800,
      600,
      (percent: number) => manager.showGlobalHint(String(percent), 0),
    );

    // Resize and re-center happen synchronously; the render does not.
    expect(invalidateSize).toHaveBeenCalledWith(false);
    expect(setView).toHaveBeenCalledWith(expect.anything(), 2, { animate: false });
    expect(doRender).not.toHaveBeenCalled();
    expect(rafQueue).toHaveLength(1);

    rafQueue[0](0);
    await vi.waitFor(() => expect(doRender).toHaveBeenCalledTimes(1));

    const args = doRender.mock.calls[0];
    expect(args[0]).toEqual({ left: 1000, top: 1000, width: 500, height: 500 });
    expect(args[4]).toBeTypeOf("function");
    args[4]!(88);
    expect(vi.mocked(manager.showGlobalHint)).toHaveBeenCalledWith("88", 0);
    // The frame callback finished, so the map state is back where it started.
    expect(manager.map.options.zoomAnimation).toBe(true);
    expect(invalidateSize.mock.calls.filter(call => call[0] === false)).toHaveLength(2);
    (window.L as any).latLngBounds = origLatLngBounds;
    rafSpy.mockRestore();
  });

  it("enlargeAndRender restores the container without rendering when aborted before the frame", () => {
    // The frame lands after the caller, so teardown can happen in between. The
    // enlarged container must be restored and the render must never start.
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      rafQueue.push(cb);
      return 1;
    });
    const origLatLngBounds = (window.L as any).latLngBounds;
    (window.L as any).latLngBounds = () => ({ getCenter: () => ({ lat: 0, lng: 0 }) });
    const invalidateSize = vi.fn();
    const setView = vi.fn();
    manager.map.getCenter = () => ({ lat: 26.08, lng: 119.3 });
    manager.map.getZoom = () => 2;
    manager.map.options = { zoomAnimation: true };
    manager.map.invalidateSize = invalidateSize;
    manager.map.setView = setView;
    const doRender = vi.fn();
    manager.doRender = doRender;

    try {
      manager.enlargeAndRender(
        { left: 1000, top: 1000, width: 500, height: 500 },
        1,
        undefined,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        800,
        600,
        undefined,
      );
      manager.abortExport();
      rafQueue[0](0);

      expect(doRender).not.toHaveBeenCalled();
      // restore() ran: the animations are back and the map was re-measured.
      expect(manager.map.options.zoomAnimation).toBe(true);
      expect(invalidateSize.mock.calls.filter(call => call[0] === false)).toHaveLength(
        2,
      );
    } finally {
      (window.L as any).latLngBounds = origLatLngBounds;
      rafSpy.mockRestore();
    }
  });

  it("onRenderSuccess neither claims 100 nor relabels: the render hint stays", async () => {
    // render() stops at 90 on purpose and the hint it left on screen is
    // PERSIST, so it is still up during the encode.  Nothing here has to
    // replace it — a relabel would only swap "loading at 90%" for a
    // message that says nothing more.
    manager.finishExport = vi.fn(async () => {});

    manager.onRenderSuccess(
      document.createElement("canvas"),
      document.querySelectorAll("x"),
    );

    expect(manager.showGlobalHint).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(manager.finishExport).toHaveBeenCalled());
  });

  it("claims 100 at the download, after the canvas is encoded", async () => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = cb =>
      cb(new Blob(["fake"], { type: "image/png" }));
    const downloadSpy = vi.spyOn(downloadMod, "download");

    try {
      manager.onRenderSuccess(
        document.createElement("canvas"),
        document.querySelectorAll("x"),
      );
      await vi.waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));

      // The 100 lands right before the download and nothing claims it
      // earlier: the encode used to sit behind a full bar with nothing to
      // show for it.
      const hints = vi
        .mocked(manager.showGlobalHint)
        .mock.calls.map((c: unknown[]) => c[0]);
      expect(hints).toEqual(["Exporting map... (100%)", "Export successful"]);
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      downloadSpy.mockRestore();
    }
  });

  it("replaces the success label with a CORS warning when a layer's tiles predominantly failed", async () => {
    // A source that rejects CORS requests draws none of its tiles: the export
    // still succeeds (the file goes out), but the hint must say the layer is
    // missing instead of a bare success.  The locale mock falls back to the
    // key itself, so the assertion is the key name.
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = cb =>
      cb(new Blob(["fake"], { type: "image/png" }));
    const downloadSpy = vi.spyOn(downloadMod, "download");
    manager.lastTileFailures = [{ total: 4, failed: 4 }];

    try {
      manager.onRenderSuccess(
        document.createElement("canvas"),
        document.querySelectorAll("x"),
      );
      await vi.waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));

      const hints = vi
        .mocked(manager.showGlobalHint)
        .mock.calls.map((c: unknown[]) => c[0]);
      expect(hints[hints.length - 1]).toBe("status_partial");
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      downloadSpy.mockRestore();
    }
  });

  it("shows the plain success label when no tile layer was predominantly failing", async () => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = cb =>
      cb(new Blob(["fake"], { type: "image/png" }));
    const downloadSpy = vi.spyOn(downloadMod, "download");
    // Sporadic misses (ocean 404s, blips) are below the threshold.
    manager.lastTileFailures = [{ total: 10, failed: 4 }];

    try {
      manager.onRenderSuccess(
        document.createElement("canvas"),
        document.querySelectorAll("x"),
      );
      await vi.waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));

      const hints = vi
        .mocked(manager.showGlobalHint)
        .mock.calls.map((c: unknown[]) => c[0]);
      // The locale mock maps status_success to its display text; the plain
      // success label must appear unchanged when nothing was blocked.
      expect(hints[hints.length - 1]).toBe("Export successful");
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      downloadSpy.mockRestore();
    }
  });

  it("clears lastTileFailures after the warning decision", async () => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = cb =>
      cb(new Blob(["fake"], { type: "image/png" }));
    const downloadSpy = vi.spyOn(downloadMod, "download");
    manager.lastTileFailures = [{ total: 1, failed: 1 }];

    try {
      manager.onRenderSuccess(
        document.createElement("canvas"),
        document.querySelectorAll("x"),
      );
      await vi.waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));
      // The stats are per-export state: read-and-clear so a second export
      // cannot inherit the first one's warning.
      expect(manager.lastTileFailures).toBeNull();
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      downloadSpy.mockRestore();
    }
  });

  it("doRender re-computes the rect from geoBounds before rendering", () => {
    // The rect the user dragged is superseded by the projected geo bounds:
    // render() receives the projected one, so the export matches the saved
    // geography rather than whatever the cursor happened to do.
    const renderSpy = vi
      .spyOn(ExportRenderer.prototype, "render")
      .mockResolvedValue(document.createElement("canvas"));
    manager.onRenderSuccess = vi.fn();

    const rect = { left: 999, top: 888, width: 50, height: 50 };
    const p = manager.doRender(rect, 1, undefined, {
      nw: { lat: 26.1, lng: 119.2 },
      se: { lat: 26.0, lng: 119.4 },
    });

    // latLngToContainerPoint maps (lat, lng) to (x, y), so the projected rect
    // is computed from those values rather than the dragged one.
    expect(renderSpy.mock.calls[0][0].left).toBe(119.2);
    expect(renderSpy.mock.calls[0][0].top).toBe(26.0);
    expect(renderSpy.mock.calls[0][0].width).toBeCloseTo(0.2);
    expect(renderSpy.mock.calls[0][0].height).toBeCloseTo(0.1);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    return p;
  });

  it("doRender captures the renderer's per-layer tile failures", async () => {
    // The renderer records what each tile layer's fetch achieved; doRender
    // threads that into the manager so finishExport can warn.  The mock
    // implementation stands in for a CORS-blocked layer: nothing drew.
    const renderSpy = vi
      .spyOn(ExportRenderer.prototype, "render")
      .mockImplementation(async function (this: ExportRenderer, ..._args: unknown[]) {
        this.tileFailures = [{ total: 4, failed: 4 }];
        return document.createElement("canvas");
      });
    manager.onRenderSuccess = vi.fn();
    manager.lastTileFailures = null;

    try {
      await manager.doRender(
        { left: 0, top: 0, width: 50, height: 50 },
        1,
        undefined,
        undefined,
      );
      expect(manager.lastTileFailures).toEqual([{ total: 4, failed: 4 }]);
    } finally {
      renderSpy.mockRestore();
    }
  });

  it("drops a canvas that lands after abortExport", async () => {
    // abortExport() bumps the render generation: a canvas already in flight is
    // retired, so it must not reach onRenderSuccess (that downloads) even though
    // the renderer eventually resolves.
    let deliver!: (canvas: HTMLCanvasElement) => void;
    const renderSpy = vi
      .spyOn(ExportRenderer.prototype, "render")
      .mockImplementation(
        () => new Promise<HTMLCanvasElement>(resolve => (deliver = resolve)),
      );
    manager.onRenderSuccess = vi.fn();
    manager.onRenderError = vi.fn();

    try {
      // SEL.CONTROL matches the Leaflet control container, so this is one of
      // the surfaces the hide-pass takes away during a render.
      const hidden = document.createElement("div");
      hidden.className = "leaflet-control-container";
      manager.mapContainer.appendChild(hidden);

      const pending = manager.doRender(
        { left: 0, top: 0, width: 10, height: 10 },
        1,
        undefined,
        undefined,
      );
      // The hide-pass runs before the render, so the control is invisible while
      // the canvas is being drawn.
      expect(hidden.classList.contains("foliplus-hidden")).toBe(true);

      manager.abortExport();
      deliver(document.createElement("canvas"));
      await pending;

      expect(manager.onRenderSuccess).not.toHaveBeenCalled();
      expect(manager.onRenderError).not.toHaveBeenCalled();
      // The hide-pass is undone, so a retired render does not leave the control
      // invisible on the map.
      expect(hidden.classList.contains("foliplus-hidden")).toBe(false);
    } finally {
      renderSpy.mockRestore();
    }
  });
});
// ── Export phase state machine ──────────────────────────────────────────────
//
// setExportPhase() is the single owner of the component's mode claim. Two P1s
// lived in its absence: doExport() registered "exporting" and then
// removeCropBox() cleared it (so guardBlocked() was ineffective for the whole
// render and MODE_CHANGE reported exporting then null), and destroy() left the
// blocker overlay, the map lock and the render in flight behind. These tests
// pin the state machine; index.test.ts covers destroy() through the real entry.
//
// Moved here from phase.test.ts: the test-path mirror guard requires every test
// file to name an existing module, and the state machine lives on ExportManager.

const srcText = (rel: string) => readFileSync(rel, "utf8");

/** A map mock for the phase tests: the mode manager and the lock targets. */
const makePhaseMap = () => {
  const container = document.createElement("div");
  return {
    getContainer: () => container,
    getBounds: () => ({
      getSouth: () => -90,
      getNorth: () => 90,
      getEast: () => 180,
      getWest: () => -180,
    }),
    latLngToContainerPoint: vi.fn(({ lat, lng }) => ({ x: lng, y: lat })),
    dragging: { disable: vi.fn(), enable: vi.fn() },
    scrollWheelZoom: { disable: vi.fn(), enable: vi.fn() },
    doubleClickZoom: { disable: vi.fn(), enable: vi.fn() },
    boxZoom: { disable: vi.fn(), enable: vi.fn() },
    keyboard: { disable: vi.fn(), enable: vi.fn() },
    touchZoom: { disable: vi.fn(), enable: vi.fn() },
    foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
    on: vi.fn(),
    off: vi.fn(),
    eachLayer: vi.fn(),
  } as never;
};

const makePhaseManager = () => {
  window.CONFIG = { ...window.CONFIG, name: "ExportControl", timeout: 7500 };
  return new ExportManager(makePhaseMap());
};

/** Arm a crop box the way showCropBox would, without building the DOM. */
const armCropBox = (manager: ExportManager) => {
  const box = document.createElement("div");
  (manager as unknown as { cropState: unknown }).cropState = {
    rect: { left: 10, top: 10, width: 100, height: 100 },
    locked: false,
    box,
    geoBounds: null,
  };
};

describe("ExportControl — the export phase owns the mode registration", () => {
  let phaseManager: ExportManager;

  beforeEach(() => {
    document.body.innerHTML = "";
    phaseManager = makePhaseManager();
  });

  it("setExportPhase writes the component's mode through one entry point", () => {
    const modes = phaseManager.modes;
    const setPhase = vi.spyOn(phaseManager, "setExportPhase");

    expect(modes.getMode("ExportControl")).toBeNull();
    phaseManager.setExportPhase("crop");
    expect(modes.getMode("ExportControl")).toBe("selecting");
    phaseManager.setExportPhase("exporting");
    expect(modes.getMode("ExportControl")).toBe("exporting");
    phaseManager.setExportPhase("idle");
    expect(modes.getMode("ExportControl")).toBeNull();
    expect(setPhase).toHaveBeenCalledTimes(3);
  });

  it("removeCropBox does not clear the exporting mode (the P1-1 state collapse)", () => {
    // The old sequence: doExport() set "exporting", then removeCropBox() set the
    // component's own mode back to null. The mode is registered by the crop
    // session, so only the crop session may release it — and the export takes it
    // over by writing "exporting" itself.
    phaseManager.setExportPhase("crop");
    armCropBox(phaseManager);
    phaseManager.setExportPhase("exporting");
    expect(phaseManager.modes.getMode("ExportControl")).toBe("exporting");

    phaseManager.removeCropBox();

    expect(
      phaseManager.modes.getMode("ExportControl"),
      "removing the crop box must not release the export's mode",
    ).toBe("exporting");
    // The crop DOM is gone and the box collapsed back to idle.
    expect(phaseManager.cropState).toBeNull();
  });

  it("an in-flight export blocks the interactive components (guardBlocked works)", () => {
    phaseManager.setExportPhase("exporting");
    expect(phaseManager.modes.isBlocked("MeasureControl")).toBe(true);
    phaseManager.setExportPhase("idle");
    expect(phaseManager.modes.isBlocked("MeasureControl")).toBe(false);
  });

  it("MODE_CHANGE reports exporting once, not exporting then null", () => {
    const seen: Array<string | null> = [];
    phaseManager.events.on("foliplus:mode:change", (p: { mode: string | null }) => {
      seen.push(p.mode);
    });

    phaseManager.setExportPhase("exporting");
    phaseManager.setExportPhase("idle");

    expect(seen).toEqual(["exporting", null]);
  });

  it("abortExport stops the in-flight export and returns the map to idle", () => {
    // The export commits: overlay up, map locked, phase exporting.
    phaseManager.setExportPhase("exporting");
    phaseManager.exportOverlay = document.createElement("div");
    phaseManager.lockMap();
    expect(phaseManager.modes.getMode("ExportControl")).toBe("exporting");

    expect(() => phaseManager.abortExport()).not.toThrow();
    expect(phaseManager.isExporting).toBe(false);
    expect(phaseManager.modes.getMode("ExportControl")).toBeNull();
    expect(phaseManager.exportOverlay).toBeNull();
    expect(phaseManager.map.dragging.enable).toHaveBeenCalled();
    expect(phaseManager.map.scrollWheelZoom.enable).toHaveBeenCalled();
  });

  it("abortExport is idempotent from idle", () => {
    expect(() => phaseManager.abortExport()).not.toThrow();
    expect(phaseManager.modes.getMode("ExportControl")).toBeNull();
    expect(phaseManager.isExporting).toBe(false);
  });

  it("removeCropBox releases a crop phase left without a box", () => {
    // Half-torn teardown: the phase says crop but cropState is already null. The
    // release must still happen, or the map stays blocked with no session.
    phaseManager.setExportPhase("crop");
    expect(phaseManager.modes.getMode("ExportControl")).toBe("selecting");
    expect(phaseManager.cropState).toBeNull();

    phaseManager.removeCropBox();

    expect(phaseManager.modes.getMode("ExportControl")).toBeNull();
  });
});

describe("ExportControl — the blocker policy has one source", () => {
  it("showCropBox and doExport read the blockers from const.ts", () => {
    // P2-10: the four-entry blockedBy tuple was transcribed into ui.ts and
    // session.ts. A divergence would mean the two entries into the same mode
    // claim different owners, so it must come from one place.
    const ui = srcText("foliplus/js/control/ExportControl/ui.ts");
    const session = srcText("foliplus/js/control/ExportControl/session.ts");
    const constFile = srcText("foliplus/js/control/ExportControl/const.ts");

    const defs = (text: string) => {
      const needle = "blockedBy: COMPONENTS.";
      let count = 0;
      let from = text.indexOf(needle);
      while (from !== -1) {
        count += 1;
        from = text.indexOf(needle, from + needle.length);
      }
      return count;
    };
    expect(defs(constFile), "const.ts defines the blocker table").toBeGreaterThan(0);
    expect(defs(ui), "ui.ts must not redefine the tuple").toBe(0);
    expect(defs(session), "session.ts must not redefine the tuple").toBe(0);
    expect(ui.indexOf("EXPORT_BLOCKERS") !== -1, "ui.ts imports the shared table").toBe(
      true,
    );
    expect(
      session.indexOf("EXPORT_BLOCKERS") !== -1,
      "session.ts imports the shared table",
    ).toBe(true);
  });
});

// Prototype-surface contract: the explicit-composition refactor keeps the
// exact same 38-name public surface. The 34 delegated names are now partitioned
// across three composed parts; the class body owns each name as a one-line
// delegate, and no declare skeleton or prototype table may come back.
const CLASS_METHODS = [
  "attachUI",
  "registerShortcuts",
  "setExportPhase",
  "unregisterShortcuts",
] as const;
const EXPORT_MANAGER_SURFACE = [
  "abortExport",
  "applyRect",
  "attachUI",
  "checkPixelLimit",
  "claimDownload",
  "defaultRect",
  "doExport",
  "doRender",
  "downloadGeoTiff",
  "endExport",
  "enlargeAndRender",
  "finishExport",
  "isEditing",
  "loadSavedBounds",
  "lockMap",
  "mountExportBlocker",
  "nudgeCropBox",
  "nudgeCropBoxDelta",
  "nudgeStart",
  "nudgeStop",
  "onKeyDown",
  "onKeyUp",
  "onMapChange",
  "onPointerCancel",
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onRenderError",
  "onRenderSuccess",
  "registerShortcuts",
  "removeExportOverlay",
  "resetCropBox",
  "restoreFromSavedBounds",
  "saveBounds",
  "setExportPhase",
  "showPreview",
  "unlockMap",
  "unregisterShortcuts",
].sort((a, b) => a.localeCompare(b));
const prototypeNames = (proto: object): string[] =>
  Object.getOwnPropertyNames(proto)
    .filter(name => name !== "constructor")
    .sort((a, b) => a.localeCompare(b));

/** Names owned by more than one part API, as "name: part N and part M". */
const duplicateOwners = (groups: ReadonlyArray<ReadonlyArray<string>>): string[] => {
  const owner = new Map<string, number>();
  const duplicates: string[] = [];
  groups.forEach((group, index) => {
    for (const name of group) {
      const previous = owner.get(name);
      if (previous === undefined) owner.set(name, index);
      else duplicates.push(`${name}: part ${previous} and part ${index}`);
    }
  });
  return duplicates;
};

describe("ExportManager prototype surface (explicit composition)", () => {
  it("the prototype contract equals the 38-name snapshot (both directions)", () => {
    expect(prototypeNames(ExportManager.prototype)).toEqual(EXPORT_MANAGER_SURFACE);
  });

  it("the three part APIs partition the contract minus class methods", () => {
    const mgr = makeManager();
    const groups = [mgr.parts.crop, mgr.parts.persistence, mgr.parts.session].map(
      part => Object.keys(part),
    );
    const names = groups.flat().sort((a, b) => a.localeCompare(b));
    const expected = EXPORT_MANAGER_SURFACE.filter(
      name => !(CLASS_METHODS as readonly string[]).includes(name),
    );
    expect(names).toEqual(expected);
    expect(duplicateOwners(groups)).toEqual([]);
  });

  it("the partition probe is not vacuous: a duplicate owner is RED", () => {
    expect(
      duplicateOwners([
        ["a", "b"],
        ["b", "c"],
      ]),
    ).toEqual(["b: part 0 and part 1"]);
    expect(duplicateOwners([["a"], ["b"]])).toEqual([]);
  });

  it("the class body owns the surface: no declare skeleton, no prototype table", () => {
    const src = readFileSync("foliplus/js/control/ExportControl/manager.ts", "utf8");
    for (const name of EXPORT_MANAGER_SURFACE) {
      expect(src, `${name} is still declared instead of implemented`).not.toMatch(
        new RegExp(`\\bdeclare ${name}\\b`),
      );
    }
    expect(src).not.toMatch(/Object\.assign\(\s*ExportManager\.prototype/);
  });

  it("a prototype spy still intercepts a delegated call-through", () => {
    const spy = vi.spyOn(ExportManager.prototype, "loadSavedBounds");
    try {
      const mgr = makeManager();
      mgr.loadSavedBounds();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
