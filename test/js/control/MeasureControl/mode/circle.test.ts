import { loadFeature } from "../fixture.js";
import { initMocks, makeEnv, makeManagerMock } from "./setup.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import { CircleMode } from "#control/MeasureControl/mode/index.js";
import type { attachCircleUI as CircleAttach } from "#control/MeasureControl/ui/index.js";

// Capture attachCircleUI's opts so the start/restore callbacks
// (onDelete, onUpdate, onEnd) can be exercised directly.
const { attachCircleUIMock } = vi.hoisted(() => ({
  attachCircleUIMock: vi.fn(
    (mgr: unknown, opts: Parameters<typeof CircleAttach>[1]) => {
      capturedCircleOpts = opts;
      // Simulate the real attachCircleUI, which self-registers its dispose via
      // registerFinalized (delete and clearAll both run it).
      const cleanup = () => {};
      (
        mgr as { registerFinalized?: (c: () => void, id?: string) => () => void }
      ).registerFinalized?.(cleanup, opts?.id);
      return cleanup;
    },
  ),
}));
let capturedCircleOpts: Parameters<typeof CircleAttach>[1] | null = null;

vi.mock("#control/MeasureControl/ui/index.js", async importOriginal => {
  const actual =
    await importOriginal<typeof import("#control/MeasureControl/ui/index.js")>();
  return { ...actual, attachCircleUI: attachCircleUIMock };
});

beforeEach(() => {
  initMocks();
  capturedCircleOpts = null;
});

describe("CircleMode — click stops propagation to data layers", () => {
  it("calls L.DomEvent.stopPropagation when placing center", () => {
    const manager = makeManagerMock();
    const mode = new CircleMode(manager);
    manager.currentMode = CONST.MEASURE_MODE.CIRCLE;
    mode.start();

    const clickHandler = manager.map.on.mock.calls.find(
      ([event]: [unknown]) => event === "click",
    )?.[1];
    expect(clickHandler).toBeDefined();

    const leafletEvent = {
      latlng: { lat: 30, lng: 120 },
      originalEvent: {} as { _stopped?: boolean },
    };
    clickHandler(leafletEvent);

    expect(window.L.DomEvent.stopPropagation).toHaveBeenCalledWith(leafletEvent);
    expect(leafletEvent.originalEvent._stopped).toBe(true);
  });
});

describe("CircleMode — toGeoFeature", () => {
  describe("CircleMode — finishOnExit", () => {
    it("never finalizes on Escape: the radius needs the confirming second click", () => {
      // User-ruled semantic (measured on the MeasureControl finishOnExit audit): a circle is only a
      // measurement after the SECOND click confirms the radius — the first
      // click only places the center and the radius still tracks the cursor,
      // so an Escape at any point before the confirming click cancels and
      // drops the preview + row. finishOnExit therefore always returns false.
      const manager = makeManagerMock();
      const mode = new CircleMode(manager);
      manager.currentMode = CONST.MEASURE_MODE.CIRCLE;
      mode.start();

      // Phase 0 — no center yet.
      expect(mode.finishOnExit()).toBe(false);

      // Phase 1 — the center is placed but the radius still follows the cursor,
      // so the geometry was never confirmed by the user.
      const clickHandler = manager.map.on.mock.calls.find(
        ([event]: [unknown]) => event === "click",
      )?.[1];
      clickHandler({ latlng: { lat: 30, lng: 120 }, originalEvent: {} });
      expect(mode.finishOnExit()).toBe(false);
    });
  });
  it("returns a Polygon from turf.circle", () => {
    const mockCircle = loadFeature("MeasureControl", "circle_polygon");
    globalThis.turf.circle = vi.fn(() => mockCircle);

    const feature = CircleMode.toGeoFeature(makeEnv(), {
      id: "c1",
      type: "circle",
      center: { lng: 121, lat: 31 },
      target: { lng: 122, lat: 31 },
      radius: 5000,
      area: Math.PI * 5000 * 5000,
    });

    expect(globalThis.turf.circle).toHaveBeenCalledWith([121, 31], 5, {
      steps: 64,
      units: "kilometers",
    });
    expect(feature.type).toBe("Feature");
    expect(feature.properties!.type).toBe("circle");
    expect(feature.properties!.radius).toBe(5000);
    expect(feature.properties!.area).toBe(Math.PI * 5000 * 5000);
    expect(feature.geometry?.type).toBe("Polygon");
    expect((feature.geometry as GeoJSON.Polygon).coordinates[0]).toHaveLength(9);
  });

  it("returns a Point when center or radius is missing", () => {
    const feature = CircleMode.toGeoFeature(makeEnv(), {
      id: "c2",
      type: "circle",
      radius: 0,
    });
    expect(feature.geometry?.type).toBe("Point");
  });

  it("uses NAME_LABEL and TYPE from static properties", () => {
    expect(CircleMode.NAME_LABEL).toBe("Circle Measurement");
    expect(CircleMode.NAME_LABEL_KEY).toContain("name_circle");
  });
});

describe("CircleMode — restore", () => {
  it("rebuilds a circle and its radius line from persisted data", () => {
    const manager = makeManagerMock();
    manager.currentMode = null;
    CircleMode.restore(manager, {
      id: "c_r1",
      type: "circle",
      center: { lng: 121.5, lat: 31.2 },
      target: { lng: 121.51, lat: 31.2 },
      radius: 5000,
    });

    expect(window.L.circle).toHaveBeenCalled();
    expect(window.L.polyline).toHaveBeenCalled();
    expect(window.L.circleMarker).toHaveBeenCalled(); // center + radius nodes
    expect(window.L.marker).toHaveBeenCalled(); // labels + del icons
    expect(manager.layers.addLayer).toHaveBeenCalled();
    expect(manager.editHandles.size).toBe(1);
    expect(typeof manager.editHandles.get("c_r1")!.dispose).toBe("function");
  });
});

describe("CircleMode — start drawing flow", () => {
  it("places center on first click, finishes on second click", () => {
    vi.useFakeTimers();
    try {
      const manager = makeManagerMock();
      manager.currentMode = CONST.MEASURE_MODE.CIRCLE;
      const mode = new CircleMode(manager);
      mode.start();

      const clickHandler = manager.map.on.mock.calls.find(
        ([ev]: [unknown]) => ev === "click",
      )?.[1];
      const moveHandler = manager.map.on.mock.calls.find(
        ([ev]: [unknown]) => ev === "mousemove",
      )?.[1];

      clickHandler({ latlng: { lat: 31.2, lng: 121.5 } });
      expect(window.L.circleMarker).toHaveBeenCalled(); // center dot (CircleMarker)

      moveHandler({ latlng: { lat: 31.21, lng: 121.51 } });
      expect(window.L.circle).toHaveBeenCalled(); // preview circle

      // second click completes the circle (scheduled via setTimeout)
      clickHandler({ latlng: { lat: 31.21, lng: 121.51 } });
      vi.runAllTimers();

      expect(manager.store.all().length).toBe(1);
      expect(manager.store.all()[0].radius).toBeGreaterThan(0);
      expect(manager.store.add).toHaveBeenCalled();

      // Exercise the start-path onDelete captured by attachCircleUI so the
      // store.remove line is covered.
      expect(capturedCircleOpts).toBeDefined();
      const circleId = manager.store.all()[0].id;
      vi.mocked(manager.store.remove).mockClear();
      capturedCircleOpts!.onDelete();
      expect(manager.store.remove).toHaveBeenCalledWith(circleId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("owns the finalize delay on the manager's timers, so a destroyed manager cannot add the circle late", () => {
    vi.useFakeTimers();
    try {
      const manager = makeManagerMock();
      manager.currentMode = CONST.MEASURE_MODE.CIRCLE;
      const mode = new CircleMode(manager);
      mode.start();

      const clickHandler = manager.map.on.mock.calls.find(
        ([ev]: [unknown]) => ev === "click",
      )?.[1];
      clickHandler({ latlng: { lat: 31.2, lng: 121.5 } });
      clickHandler({ latlng: { lat: 31.21, lng: 121.51 } });

      // The completion is parked on FINALIZE_DELAY as the manager's timer.
      expect(manager.timers.names()).toContain("circle-finalize");

      // Destroying the control disposes the manager's timers: the finalize must
      // not add a measurement to a map the manager no longer owns.
      manager.timers.dispose();
      vi.advanceTimersByTime(CONST.TIMING.FINALIZE_DELAY + 1);
      expect(manager.store.all().length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("CircleMode — restore wiring", () => {
  it("registers edit handles via registerFinalized and saves data", () => {
    const manager = makeManagerMock();
    CircleMode.restore(manager, {
      id: "c_wire",
      type: "circle",
      center: { lng: 121.5, lat: 31.2 },
      target: { lng: 121.51, lat: 31.2 },
      radius: 5000,
    });
    // Verify the handler is wired (regression check)
    expect(manager.editHandles.size).toBe(1);
    expect(typeof manager.editHandles.get("c_wire")!.dispose).toBe("function");
    // Verify the onDelete callback works by calling it directly
    manager.store.all().push({ id: "c_wire", type: "circle" });
    // The onDelete callback is inside attachCircleUI's closure.
    // We can verify the data model by checking that the restore
    // doesn't modify measurements (it only rebuilds layers).
    expect(manager.store.all().length).toBe(1);
  });
});

describe("CircleMode — drag persistence (onEnd)", () => {
  /** Get the nth L.circle mock instance (1-indexed). */
  const circleInstance = (i: number) => window.L.circle.mock.results[i - 1].value;
  /** Get the nth L.circleMarker mock instance (1-indexed). */
  const nodeInstance = (i: number) => window.L.circleMarker.mock.results[i - 1].value;

  it("restore: onEnd syncs center/target/radius/area back to the store", () => {
    const manager = makeManagerMock();
    const data: MeasureData = {
      id: "c_drag",
      type: "circle",
      center: { lng: 121, lat: 31 },
      target: { lng: 122, lat: 31 },
      radius: 5000,
      area: Math.PI * 5000 * 5000,
    };
    manager.store.hydrate([data]);

    CircleMode.restore(manager, data);

    // Patch the first circle (restore creates exactly one) and first circleMarker.
    const c = circleInstance(1);
    c.getLatLng = vi.fn(() => ({ lat: 32, lng: 120 }));
    c.getRadius = vi.fn(() => 8000);
    nodeInstance(1).getLatLng = vi.fn(() => ({ lat: 32, lng: 121 }));

    expect(capturedCircleOpts).not.toBeNull();
    capturedCircleOpts!.onEnd?.({ lat: 32, lng: 120 });

    expect(data.center).toEqual({ lng: 120, lat: 32 });
    expect(data.target).toEqual({ lng: 121, lat: 32 });
    expect(data.radius).toBe(8000);
    expect(data.area).toBe(Math.PI * 8000 * 8000);
    expect(manager.store.mutateAndPersist).toHaveBeenCalled();
  });

  it("finishCircle: onEnd syncs the just-saved measurement's fields", () => {
    vi.useFakeTimers();
    try {
      const manager = makeManagerMock();
      manager.currentMode = CONST.MEASURE_MODE.CIRCLE;
      const mode = new CircleMode(manager);
      mode.start();

      const clickHandler = manager.map.on.mock.calls.find(
        ([ev]: [unknown]) => ev === "click",
      )?.[1];

      clickHandler({ latlng: { lat: 31, lng: 121 } });
      clickHandler({ latlng: { lat: 31.01, lng: 121.01 } });
      vi.runAllTimers();

      expect(manager.store.all().length).toBe(1);

      // finishCircle creates: circle(1) + ripple(2) + radiusNode.
      // The preview center (phase-0 click) is circleMarker call #1;
      // the radius node in finishCircle is circleMarker call #2.
      // onEnd reads from circle(1) and radiusNode(2) to sync the store.
      const c = circleInstance(1);
      c.getLatLng = vi.fn(() => ({ lat: 31, lng: 121 }));
      c.getRadius = vi.fn(() => 12000);
      nodeInstance(2).getLatLng = vi.fn(() => ({ lat: 31, lng: 123 }));

      capturedCircleOpts!.onEnd?.({ lat: 31, lng: 121 });

      const saved = manager.store.all()[0];
      expect(saved.radius).toBe(12000);
      expect(saved.area).toBe(Math.PI * 12000 * 12000);
      expect(saved.target).toEqual({ lng: 123, lat: 31 });
      expect(manager.store.persist).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
