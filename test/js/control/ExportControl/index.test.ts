// Verifies ExportControl.destroy() tears down an export that is still running.
//
// The entry was the component's only teardown and it cleared exactly two things:
// the crop box and the registered shortcuts.  An export commits far more -- a
// blocker overlay on document.body, a map locked against pan/zoom, a mode held
// on the shared ModeManager, and a render promise that can still be awaiting
// tile loads.  None of it was released, so map.removeControl() left the page
// blocked and the map undraggable until the render happened to finish (tile
// timeouts run to CONFIG.timeout = 7.5s) and a rebuilt manager could run beside
// the abandoned one.
//
// index.ts is coverage-excluded (it mounts through the IIFE and needs the full
// Leaflet runtime), so this file follows
// test/js/control/HeatmapControl/index.test.ts: install a minimal L.Control and
// map before importing the entry, then reach the instance through the map.
// addTo records the control without running onAdd -- buildDom needs the full
// Leaflet runtime and is covered by the browser suite; the lazy getter and
// destroy() do not.
import { asDouble } from "#test/fixture.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  LAYER_API_CAPABILITIES,
  LAYER_REASON,
  type LayerApi,
} from "#core/layer/index.js";

type CapturedControl = {
  log: { warn: (...args: unknown[]) => void };
  manager: unknown;
  mgr: unknown;
  destroy: () => void;
};

/** A complete LayerApi double satisfying the real contract, so the entry's
 *  requireLayerApi() shape check passes on typed ground. */
const realLayerApi = (): LayerApi =>
  ({
    capabilities: LAYER_API_CAPABILITIES,
    isLayerControlMounted: false,
    getVisibility: () => null,
    layerIds: [],
    unregisterLayer: () => false,
    deleteLayer: () => false,
    clearPersisted: () => false,
    setStyle: () => false,
    view: () => ({ rows: [], version: 0 }),
    getLayer: () => null,
    dispatch: () => ({ ok: false, reason: LAYER_REASON.dispatch.NOT_ATTACHED }),
    createCanvas: vi.fn(),
    createLayers: vi.fn(),
    forEachFeature: () => {},
    getLayerPanes: () => [],
    getExportFacts: () => null,
    registerFilterHost: () => () => {},
    setFilterDeclaration: () => {},
    getFilterValue: () => undefined,
    getFilterSlot: () => null,
    getFilterModel: () => null,
    canFilter: () => false,
    getFeatureCount: () => null,
    markLayerUpdated: () => false,
    moveLayer: () => false,
    getStyle: () => null,
    getPaint: () => null,
    notifyDataChanged: () => {},
  }) satisfies LayerApi;

const container = document.createElement("div");
const lock = { disable: vi.fn(), enable: vi.fn() };

class MockMap {
  foliplus: { layerApi: LayerApi };
  handlers: Record<string, Array<(...args: unknown[]) => void>> = {};

  /** The handles lockMap() reaches for, all recording into one stub so the test
   *  measures the same thing unlockMap() releases. */
  dragging = lock;
  scrollWheelZoom = lock;
  doubleClickZoom = lock;
  boxZoom = lock;
  keyboard = lock;
  touchZoom = lock;

  constructor() {
    this.foliplus = { layerApi: realLayerApi() };
  }

  on(type: string, fn: (...args: unknown[]) => void): this {
    (this.handlers[type] ??= []).push(fn);
    return this;
  }

  off(type: string, fn: (...args: unknown[]) => void): this {
    this.handlers[type] = (this.handlers[type] ?? []).filter(f => f !== fn);
    return this;
  }

  getContainer(): HTMLElement {
    return container;
  }

  getBounds(): { contains: () => boolean } {
    return { contains: () => true };
  }

  getZoom(): number {
    return 8;
  }

  getCenter(): { lat: number; lng: number } {
    return { lat: 0, lng: 0 };
  }

  eachLayer(_fn: (layer: unknown) => void): this {
    return this;
  }
}

class MockControl {
  options: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }

  addTo(_map: unknown): this {
    captured = asDouble<CapturedControl>(this);
    return this;
  }
}

let captured: CapturedControl | null = null;
let mockMap: MockMap;

describe("ExportControl entry -- destroying mid-export", () => {
  let ctrl: CapturedControl;

  beforeAll(async () => {
    (window as unknown as { CONFIG: unknown }).CONFIG = {
      name: "ExportControl",
      position: "topleft",
      localeCode: "en",
      timeout: 7500,
      maxPixels: null,
      scale: 2,
      format: "png",
      filename: "map",
      quality: 0.9,
    };
    (window as unknown as { L: unknown }).L = { Control: MockControl };
    mockMap = new MockMap();
    (window as unknown as { map: unknown }).map = mockMap;
    vi.resetModules();
    // Everything below is imported after the reset, so it shares one fresh
    // module graph. The owner table says a real LayerControl is here (not the
    // mounted object's shape), and CORE_OWNER_AUTHORITY is a per-instance
    // unique symbol: a fixture imported before the reset would carry the old
    // symbol and the fresh registry would refuse the reserved namespace.
    const core = await import("#core/layer/index.js");
    const { makeProducer } = await import("./fixture.js");
    core.registerLayerControl(mockMap, mockMap.foliplus.layerApi);
    await import("#control/ExportControl/index.js");
    expect(captured, "the IIFE should have mounted the control").not.toBeNull();
    ctrl = captured as CapturedControl;
    // This unit test reaches the lazy manager without onAdd, so the base
    // class never binds the producer. Install the same capability the mount
    // would, before the getter runs.
    asDouble<{ eventProducer: unknown }>(ctrl).eventProducer =
      makeProducer(mockMap).producer;
  });

  it("removes the blocker, unlocks the map and releases the mode", () => {
    const manager = ctrl.mgr as {
      exportOverlay: HTMLElement | null;
      readonly isExporting: boolean;
      setExportPhase: (phase: "idle" | "crop" | "exporting") => void;
      lockMap: () => void;
      unlockMap: () => void;
      modes: {
        getMode: (c: string) => string | null;
        setMode: (c: string, m: string | null) => void;
      };
    };

    // Arm the state an in-flight export owns.  Nothing here stands in for the
    // pipeline: the overlay and the map lock are created exactly as startExport
    // creates them, so destroy() is measured against what the export actually
    // leaves behind.
    manager.setExportPhase("exporting");
    manager.lockMap();
    manager.exportOverlay = document.createElement("div");
    manager.exportOverlay.className = "foliplus-export-blocker";
    document.body.appendChild(manager.exportOverlay);

    expect(manager.modes.getMode("ExportControl")).toBe("exporting");
    expect(document.querySelector(".foliplus-export-blocker")).not.toBeNull();
    // The map is locked: panning is off for the duration of the export.
    expect(lock.disable).toHaveBeenCalled();

    // destroy() reports isolated step failures instead of throwing; keep the
    // expected report out of the test output.
    vi.spyOn(ctrl.log, "warn").mockImplementation(() => {});
    expect(() => ctrl.destroy()).not.toThrow();

    expect(manager.isExporting, "the export flag must not outlive the control").toBe(
      false,
    );
    expect(
      manager.modes.getMode("ExportControl"),
      "the mode must be released or the map stays blocked for every component",
    ).toBeNull();
    expect(
      manager.exportOverlay,
      "the blocker overlay must come off document.body",
    ).toBeNull();
    expect(document.querySelector(".foliplus-export-blocker")).toBeNull();
    expect(
      lock.enable,
      "map interaction must be restored to the user",
    ).toHaveBeenCalled();
    // defineControl() nulls the manager after the component's own destroy hook,
    // so a rebuilt control cannot talk to the abandoned one.
    expect(ctrl.manager).toBeNull();
  });

  it("releases an on-screen preview through the real destroy() entry", () => {
    // The session-level cases drive manager.dismissPreview() directly, so
    // nothing pinned the index.ts teardown calling it: deleting that one line
    // left every test green while destroy() stranded the preview <img> and
    // its object URL (the auto-dismiss timer is disposed, so nothing could
    // ever fire). Drive the real control entry instead: show a preview on
    // the lazily created manager, spy on the real URL APIs, then destroy().
    const created: string[] = [];
    const revoked: string[] = [];
    let seq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:preview-${seq++}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });
    const manager = ctrl.mgr as {
      showPreview: (blob: Blob) => void;
      previewRelease: { url: string } | null;
      timers: { names: () => string[] };
    };
    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(created).toEqual(["blob:preview-0"]);
    expect(manager.previewRelease?.url).toBe("blob:preview-0");
    expect(document.querySelectorAll("img.foliplus-export-preview")).toHaveLength(1);

    vi.spyOn(ctrl.log, "warn").mockImplementation(() => {});
    ctrl.destroy();

    expect(revoked, "the in-flight preview URL must be revoked exactly once").toEqual([
      "blob:preview-0",
    ]);
    expect(
      document.querySelectorAll("img.foliplus-export-preview"),
      "no preview <img> may outlive the control",
    ).toHaveLength(0);
    expect(manager.previewRelease).toBeNull();
    expect(manager.timers.names()).toEqual([]);
    expect(ctrl.manager).toBeNull();
  });

  it("is a no-op when nothing is in flight", () => {
    vi.spyOn(ctrl.log, "warn").mockImplementation(() => {});
    expect(() => ctrl.destroy()).not.toThrow();
    expect(ctrl.manager).toBeNull();
    expect(document.querySelector(".foliplus-export-blocker")).toBeNull();
  });
});
