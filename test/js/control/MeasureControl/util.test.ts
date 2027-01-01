import { asInvalidInput } from "#test/fixture.js";
import { makeControlEnv } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reverseGeocode } from "#core/geocode/index.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { stopEvent } from "#platform/dom.js";
import { createLogger } from "#platform/log.js";
import * as CONST from "#control/MeasureControl/const.js";
import {
  bindNodeDrag,
  buildEditOverlay,
  isDragSyntheticClick,
  markDragSyntheticClick,
} from "#control/MeasureControl/edit.js";
import * as Util from "#control/MeasureControl/util.js";

vi.mock("#core/geocode/index.js", () => ({
  reverseGeocode: vi.fn(),
}));

type FakeEvent = Pick<Event, "preventDefault" | "stopPropagation">;
const fakeEv = (): FakeEvent => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() });

const makeEnv = (): ControlEnv => {
  window.CONFIG = { ...window.CONFIG, name: "MeasureControl", localeCode: "en" };
  return makeControlEnv();
};

beforeEach(() => {
  // Consume any pending drag-synthetic-click flag so a prior test's drag end
  // doesn't leak into this test's click handler.
  isDragSyntheticClick();
  vi.mocked(reverseGeocode).mockReset();
  globalThis.turf = {
    point: (coords: unknown) => ({ coords }),
    polygon: vi.fn(rings => ({ type: "Polygon", coordinates: rings })),
    area: vi.fn(() => 5000),
    midpoint: vi.fn(() => ({ geometry: { coordinates: [50, 50] } })),
    distance: vi.fn(() => 100),
    bearing: vi.fn(() => 45),
    destination: vi.fn((coord, _, bearing) => ({
      geometry: { coordinates: [coord[0] + bearing, coord[1] + bearing] },
    })),
  };
});

afterEach(() => {
  delete globalThis.turf;
});

describe("pointsToLatLngs", () => {
  it("converts {lng,lat} points to LatLng array", () => {
    const result = Util.pointsToLatLngs([
      { lng: 119.3, lat: 26.08 },
      { lng: 119.31, lat: 26.09 },
    ]);
    expect(result).toEqual([
      { lat: 26.08, lng: 119.3 },
      { lat: 26.09, lng: 119.31 },
    ]);
  });

  it("handles empty array", () => {
    expect(Util.pointsToLatLngs([])).toEqual([]);
  });
});

describe("formatDistance", () => {
  it("formats meters below the km threshold", () => {
    expect(Util.formatDistance(500)).toBe("500 m");
  });

  it("formats km above the threshold", () => {
    expect(Util.formatDistance(1500)).toBe("1.5 km");
  });

  it("groups km values with a thousands separator", () => {
    expect(Util.formatDistance(1_234_567)).toBe("1,234.6 km");
  });
});

describe("formatArea", () => {
  it("formats m² below 1e6", () => {
    expect(Util.formatArea(1234)).toBe("1,234 m²");
  });

  it("formats km² at or above 1e6", () => {
    expect(Util.formatArea(2_500_000)).toBe("2.50 km²");
  });

  it("groups km² values with a thousands separator", () => {
    expect(Util.formatArea(1_234_567_890)).toBe("1,234.57 km²");
  });
});

describe("label div icons", () => {
  it("buildLabelDivIcon builds a divIcon with label html", () => {
    Util.buildLabelDivIcon("hi", [0, -10], "extra");
    expect(window.L.divIcon).toHaveBeenCalled();
    const opts = window.L.divIcon.mock.calls[0][0];
    expect(opts.html).toContain("foliplus-measure-label");
    expect(opts.html).toContain("extra");
    expect(opts.html).toContain("hi");
  });

  it("buildMidLabelDivIcon uses the mid anchor and class", () => {
    Util.buildMidLabelDivIcon("mid");
    const opts = window.L.divIcon.mock.calls[0][0];
    expect(opts.html).toContain("foliplus-measure-label-mid");
  });

  it("buildLabelDivIcon falls back to the default anchor when none is given", () => {
    Util.buildLabelDivIcon("hi");
    const opts = window.L.divIcon.mock.calls[0][0];
    expect(opts.iconAnchor).toEqual([0, -10]);
  });
});

describe("buildNode", () => {
  it("creates a circle marker with default class", () => {
    Util.buildNode({ lat: 1, lng: 2 });
    expect(window.L.circleMarker).toHaveBeenCalledWith(
      { lat: 1, lng: 2 },
      { radius: 5, className: Util.nodeClass("hollow") },
    );
    // The shared dot look is on every node; the hook class stays for selectors.
    expect(Util.nodeClass("hollow")).toBe(
      "foliplus-dot foliplus-dot-hollow foliplus-measure-node",
    );
    expect(Util.nodeClass("solid")).toBe(
      "foliplus-dot foliplus-dot-solid foliplus-measure-node",
    );
  });

  it("accepts a custom className", () => {
    Util.buildNode({ lat: 1, lng: 2 }, "custom");
    expect(window.L.circleMarker.mock.calls[0][1].className).toBe("custom");
  });
});

describe("nodeRadius", () => {
  it("derives (size - stroke) / 2 from the shared tokens", () => {
    // setup.ts installs the default pair (12.5 / 2.5) — radius 5.
    expect(Util.nodeRadius()).toBe(5);
  });

  it("throws when the tokens are unreadable", () => {
    const root = document.documentElement;
    const prevSize = root.style.getPropertyValue("--foliplus-dot-size");
    root.style.removeProperty("--foliplus-dot-size");
    Util.resetNodeRadiusCache();
    try {
      expect(() => Util.nodeRadius()).toThrow(/dot-size/);
    } finally {
      root.style.setProperty("--foliplus-dot-size", prevSize);
      Util.resetNodeRadiusCache();
    }
  });

  it("caches the derived radius across calls", () => {
    expect(Util.nodeRadius()).toBe(5);
    // Mutating the token does not change the cached value until reset.
    const root = document.documentElement;
    const prev = root.style.getPropertyValue("--foliplus-dot-size");
    root.style.setProperty("--foliplus-dot-size", "16px");
    try {
      expect(Util.nodeRadius()).toBe(5);
    } finally {
      root.style.setProperty("--foliplus-dot-size", prev);
      Util.resetNodeRadiusCache();
    }
  });
});

describe("setLabelText", () => {
  it("updates the label element text", () => {
    const labelEl = document.createElement("span");
    const marker = { getElement: () => ({ querySelector: () => labelEl }) };
    Util.setLabelText(marker, "new text");
    expect(labelEl.textContent).toBe("new text");
  });

  it("does nothing when the marker has no element", () => {
    const marker = { getElement: () => null };
    expect(() => Util.setLabelText(marker, "new text")).not.toThrow();
  });

  it("does nothing when the label element is absent", () => {
    const marker = { getElement: () => ({ querySelector: () => null }) };
    expect(() => Util.setLabelText(marker, "new text")).not.toThrow();
  });
});

describe("animateDashSweep", () => {
  it("applies sweep style and cleans up on animationend", () => {
    const path = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path",
    ) as SVGPathElement;
    path.getTotalLength = () => 120;
    const setProperty = vi.spyOn(path.style, "setProperty");
    const removeProperty = vi.spyOn(path.style, "removeProperty");
    const classAdd = vi.spyOn(path.classList, "add");
    Util.animateDashSweep(path);
    expect(setProperty).toHaveBeenCalledWith("--foliplus-sweep-length", "120");
    expect(classAdd).toHaveBeenCalledWith("foliplus-measure-dash-sweep");

    path.dispatchEvent(new Event("animationend"));
    expect(path.classList.contains("foliplus-measure-dash-sweep")).toBe(false);
    expect(removeProperty).toHaveBeenCalled();
  });

  it("does nothing for zero-length paths", () => {
    const path = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path",
    ) as SVGPathElement;
    path.getTotalLength = () => 0;
    expect(() => Util.animateDashSweep(path)).not.toThrow();
  });
});

describe("recalculateSegments", () => {
  it("computes segments and total distance", () => {
    const points = [
      { lng: 0, lat: 0 },
      { lng: 1, lat: 1 },
      { lng: 2, lat: 2 },
    ];
    const result = Util.recalculateSegments(points);
    expect(result.segments).toHaveLength(2);
    expect(result.totalDistance).toBe(200);
    expect(result.segments[0].distance).toBe(100);
  });
});

describe("formatSegmentLabel", () => {
  it("returns only distance when isBearingShown is off", () => {
    const env = makeEnv();
    env.config.isBearingShown = false;
    expect(
      Util.formatSegmentLabel(env, { lng: 0, lat: 0 }, { lng: 0, lat: 1 }, 500),
    ).toBe("500 m");
  });

  it("includes bearing when isBearingShown is on", () => {
    const env = makeEnv();
    env.config.isBearingShown = true;
    globalThis.turf.bearing = vi.fn(() => 45);
    const a = { lng: 0, lat: 0 };
    const b = { lng: 0, lat: 1 };
    const label = Util.formatSegmentLabel(env, a, b, 500);
    expect(label).toBe("45° | 500 m");
  });
});

describe("buildPopup", () => {
  it("returns an element whose address text is a TextNode, not parsed markup", () => {
    const env = makeEnv();
    const result = Util.buildPopup(env, 1, 2, "<img src=x onerror=alert(1)>addr");
    expect(result).toBeInstanceOf(HTMLElement);
    expect(result.querySelectorAll("img")).toHaveLength(0);
    expect(result.textContent).toContain("<img src=x onerror=alert(1)>addr");
  });
});

describe("stopEvent", () => {
  it("prevents default and stops propagation", () => {
    const event = Object.assign(new Event("click", { cancelable: true }), {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    stopEvent(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });
});

describe("formatDistance boundary", () => {
  it("formats exactly 1000m as '1 km'", () => {
    expect(Util.formatDistance(1000)).toBe("1.0 km");
  });

  it("formats 999m as '999 m'", () => {
    expect(Util.formatDistance(999)).toBe("999 m");
  });
});

describe("formatArea boundary", () => {
  it("formats exactly 1e6 m² as '1.00 km²'", () => {
    expect(Util.formatArea(1_000_000)).toBe("1.00 km²");
  });

  it("formats 999999 m² with locale thousands separator", () => {
    expect(Util.formatArea(999_999)).toBe("999,999 m²");
  });
});

describe("formatting constants", () => {
  // The unit ladder the renderers depend on. These pin the precision contract:
  // sub-threshold units show no false decimals, and the km/km² branches carry
  // more digits than the raw meters do.
  it("small-unit branches carry no decimals", () => {
    expect(CONST.UNIT_FORMAT.SMALL_DECIMALS).toBe(0);
  });

  it("the km branch carries one more digit than the meters branch", () => {
    expect(CONST.UNIT_FORMAT.KM_DECIMALS).toBe(1);
    expect(CONST.UNIT_FORMAT.KM_DECIMALS).toBeGreaterThan(
      CONST.UNIT_FORMAT.SMALL_DECIMALS,
    );
  });

  it("the km² branch carries two decimals", () => {
    expect(CONST.UNIT_FORMAT.KM2_DECIMALS).toBe(2);
  });

  it("the km threshold matches the divisor used by formatDistance", () => {
    // formatDistance divides by a hard-coded 1000, so a changed threshold here
    // would silently desynchronize the unit label from the magnitude.
    expect(CONST.UNIT_FORMAT.KM_THRESHOLD).toBe(1000);
  });

  it("every fraction-digit constant is a non-negative integer", () => {
    // formatNumber pins minimumFractionDigits === maximumFractionDigits, so a
    // fractional or negative value would throw a RangeError at runtime.
    for (const n of [
      CONST.UNIT_FORMAT.SMALL_DECIMALS,
      CONST.UNIT_FORMAT.KM_DECIMALS,
      CONST.UNIT_FORMAT.KM2_DECIMALS,
    ]) {
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("recalculateSegments edge cases", () => {
  it("returns empty segments for single point", () => {
    const result = Util.recalculateSegments([{ lat: 0, lng: 0 }]);
    expect(result.segments).toHaveLength(0);
    expect(result.totalDistance).toBe(0);
  });

  it("returns empty segments for empty array", () => {
    const result = Util.recalculateSegments([]);
    expect(result.segments).toHaveLength(0);
    expect(result.totalDistance).toBe(0);
  });

  it("computes one segment for two points", () => {
    const result = Util.recalculateSegments([
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
    ]);
    expect(result.segments).toHaveLength(1);
    expect(result.totalDistance).toBe(result.segments[0].distance);
  });
});

describe("getEventTarget", () => {
  it("returns the target from a LeafletMouseEvent", () => {
    const el = document.createElement("div");
    const event = Object.assign(new MouseEvent("click"), {
      originalEvent: { target: el },
      latlng: L.latLng(0, 0),
    });
    expect(Util.getEventTarget(event)).toBe(el);
  });

  it("returns null when originalEvent is missing", () => {
    const event = {} as L.LeafletMouseEvent;
    expect(Util.getEventTarget(event)).toBeNull();
  });
});

describe("buildEditOverlay", () => {
  function makeMap() {
    return {
      on: vi.fn(),
      off: vi.fn(),
    };
  }

  function makeMgr(overrides: Record<string, unknown> = {}) {
    return { map: makeMap(), isEditMode: true, ...overrides };
  }

  it("exposes open and dispose", () => {
    const mgr = makeMgr();
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn() });

    expect(typeof overlay.open).toBe("function");
    expect(typeof overlay.dispose).toBe("function");
    expect(typeof overlay.close).toBe("function");
  });

  it("close() is a no-op when the overlay is not open", () => {
    const onEmpty = vi.fn();
    const overlay = buildEditOverlay(makeMgr(), {
      onOpen: vi.fn(),
      onEmpty,
    });

    overlay.close();

    expect(onEmpty).not.toHaveBeenCalled();
  });

  it("fires onOpen and stops Leaflet propagation on open", () => {
    const mgr = makeMgr();
    const onOpen = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen });
    const ev = { originalEvent: {} };

    overlay.open(ev);

    expect(onOpen).toHaveBeenCalledTimes(1);
    // Stops layer → map propagation so the overlay's own map-click handler
    // (which closes it) doesn't fire right after open.
    expect(window.L.DomEvent.stopPropagation).toHaveBeenCalledWith(ev);
  });

  it("closes other open overlays on open (single ✕ set at a time)", () => {
    const closeOtherEditOverlays = vi.fn();
    const mgr = makeMgr({ closeOtherEditOverlays });
    const overlay = buildEditOverlay(mgr, {
      onOpen: vi.fn(),
      id: "m42",
    });

    overlay.open({ originalEvent: {} });

    expect(closeOtherEditOverlays).toHaveBeenCalledTimes(1);
    expect(closeOtherEditOverlays).toHaveBeenCalledWith("m42");
  });

  it("does not open when not in edit mode", () => {
    const mgr = makeMgr({ isEditMode: false });
    const onOpen = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen });

    overlay.open({});

    expect(onOpen).not.toHaveBeenCalled();
  });

  it("does not open on a drag-synthetic click", () => {
    const onOpen = vi.fn();
    const overlay = buildEditOverlay(makeMgr(), { onOpen });

    markDragSyntheticClick();
    overlay.open({ originalEvent: {} });

    expect(onOpen).not.toHaveBeenCalled();
  });

  it("does not re-open while already open", () => {
    const mgr = makeMgr();
    const onOpen = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen });

    overlay.open({});
    overlay.open({});

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("fires onEmpty when empty space is clicked", () => {
    const map = makeMap();
    const mgr = { map, isEditMode: true };
    const onEmpty = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn(), onEmpty });

    // find the map-click handler registered by buildEditOverlay
    overlay.open({});
    const mapClickHandler = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "click",
    )?.[1];
    expect(mapClickHandler).toBeDefined();
    mapClickHandler();
    expect(onEmpty).toHaveBeenCalledTimes(1);
  });

  it("ignores a drag-synthetic click", () => {
    const map = makeMap();
    const mgr = { map, isEditMode: true };
    const onEmpty = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn(), onEmpty });

    overlay.open({});
    const mapClickHandler = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "click",
    )?.[1];
    markDragSyntheticClick();
    mapClickHandler();
    expect(onEmpty).not.toHaveBeenCalled();
  });

  it("registers and cleans up the map-click listener", () => {
    const map = makeMap();
    const mgr = { map, isEditMode: true };
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn() });

    overlay.open(fakeEv());
    overlay.dispose();

    expect(map.off).toHaveBeenCalledWith("click", expect.any(Function));
  });

  it("registers a closer and close() hides the overlay via onEmpty", () => {
    const closers: Array<() => void> = [];
    const mgr = {
      map: makeMap(),
      isEditMode: true,
      registerEditOverlayCloser: (c: () => void) => {
        closers.push(c);
        return () => {
          const i = closers.indexOf(c);
          if (i !== -1) closers.splice(i, 1);
        };
      },
    };
    const onEmpty = vi.fn();
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn(), onEmpty });

    overlay.open({});
    expect(closers).toHaveLength(1);

    closers[0]();
    expect(onEmpty).toHaveBeenCalledTimes(1);
  });

  it("dispose unregisters the closer so deleted measurements drop their entry", () => {
    const closers: Array<() => void> = [];
    const mgr = {
      map: makeMap(),
      isEditMode: true,
      registerEditOverlayCloser: (c: () => void) => {
        closers.push(c);
        return () => {
          const i = closers.indexOf(c);
          if (i !== -1) closers.splice(i, 1);
        };
      },
    };
    const overlay = buildEditOverlay(mgr, { onOpen: vi.fn() });
    expect(closers).toHaveLength(1);

    overlay.dispose();
    expect(closers).toHaveLength(0);
  });
});

describe("markDragSyntheticClick / isDragSyntheticClick", () => {
  it("returns true once after markDragSyntheticClick", () => {
    markDragSyntheticClick();
    expect(isDragSyntheticClick()).toBe(true);
    expect(isDragSyntheticClick()).toBe(false); // consumed-on-read
  });

  it("returns false by default", () => {
    expect(isDragSyntheticClick()).toBe(false);
  });
});

describe("bindNodeDrag", () => {
  it("re-queries the node element when applying the move cursor (regression)", () => {
    // resortLayers() re-creates a node's SVG path, so a cursor captured at
    // bind time would go stale and the "move" cursor would silently stop.
    let current: { style: { cursor: string } } = { style: { cursor: "" } };
    const node = {
      on: vi.fn(),
      off: vi.fn(),
      getElement: vi.fn(() => current),
      setLatLng: vi.fn(),
    };
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {});

    // Simulate the node's element being replaced (resortLayers re-render).
    current = { style: { cursor: "" } };

    setEnabled(true);
    expect(current.style.cursor).toBe("move");
  });

  it("calls onDrag and onEnd through the drag lifecycle", () => {
    const node = {
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => ({ lat: 1, lng: 1 })),
      setLatLng: vi.fn(),
    };
    const del = { on: vi.fn(), off: vi.fn(), setLatLng: vi.fn() };
    const onDrag = vi.fn();
    const onEnd = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(
        (raw: { clientX: number; clientY: number }) => ({
          x: raw.clientX,
          y: raw.clientY,
        }),
      ),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };

    const { setEnabled, dispose } = bindNodeDrag(node, del, map, {
      onDrag,
      onEnd,
    });
    setEnabled(true);

    // find handlers
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onNodeUp = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mouseup",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 }, latlng: { lat: 1, lng: 1 } });
    expect(map.dragging.disable).toHaveBeenCalled();

    onMove({ originalEvent: { clientX: 10, clientY: 0 }, latlng: { lat: 2, lng: 2 } });
    expect(node.setLatLng).toHaveBeenCalledWith({ lat: 2, lng: 2 });
    expect(del.setLatLng).toHaveBeenCalledWith({ lat: 2, lng: 2 });
    expect(onDrag).toHaveBeenCalledWith({ lat: 2, lng: 2 });

    // node-level mouseup delegates to the shared onUp handler
    onNodeUp({
      originalEvent: { clientX: 10, clientY: 0 },
      latlng: { lat: 2, lng: 2 },
    });
    expect(onEnd).toHaveBeenCalledWith({ lat: 2, lng: 2 });
    expect(map.dragging.enable).toHaveBeenCalled();

    dispose();
    expect(node.off).toHaveBeenCalledWith("mousedown", expect.any(Function));
  });

  it("invokes onDrag before moving the node (findPtIdx sees the old latlng)", () => {
    // Regression: onDrag handlers in distance/polygon locate the point by
    // node.getLatLng(); if the node is moved first, they can't find it and the
    // drag silently no-ops.
    let currentLatLng = { lat: 1, lng: 1 };
    const node = {
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => currentLatLng),
      setLatLng: vi.fn(l => {
        currentLatLng = l;
      }),
    };
    const seen: Array<{ lat: number; lng: number }> = [];
    const onDrag = vi.fn(() => {
      seen.push(node.getLatLng());
    });
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(
        (raw: { clientX: number; clientY: number }) => ({
          x: raw.clientX,
          y: raw.clientY,
        }),
      ),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, { onDrag });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    onMove({ originalEvent: { clientX: 10, clientY: 0 }, latlng: { lat: 2, lng: 2 } });

    // During onDrag the node still reports its ORIGINAL position.
    expect(seen).toEqual([{ lat: 1, lng: 1 }]);
    // After onDrag, the node is moved.
    expect(node.setLatLng).toHaveBeenCalledWith({ lat: 2, lng: 2 });
  });

  it("does not drag when enabled is false", () => {
    const node = { on: vi.fn(), off: vi.fn() };
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {});
    // enabled defaults to false
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    onDown({});
    expect(map.dragging.disable).not.toHaveBeenCalled();
    setEnabled(true);
    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    expect(map.dragging.disable).toHaveBeenCalled();
  });

  it("skips onEnd when movement stayed inside the tap threshold", () => {
    const node = { on: vi.fn(), off: vi.fn() };
    const onEnd = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };

    const { setEnabled } = bindNodeDrag(node, null, map, { onEnd });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];
    const onUp = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mouseup",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    // movement of 2px < DRAG_THRESHOLD (4px)
    onMove({ originalEvent: { clientX: 2, clientY: 0 } });
    onUp({ originalEvent: { clientX: 2, clientY: 0 } });
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("ends an interrupted drag and gives the map back", () => {
    // The reported shape: press a node, switch windows, release there. No
    // mouseup reaches this page, so the drag would keep moving the node — and
    // the map's own dragging, disabled by the press, would stay off for good.
    const latlng = { lat: 3, lng: 4 };
    const node = {
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => latlng),
      setLatLng: vi.fn(),
    };
    const onDrag = vi.fn();
    const onEnd = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(
        (raw: { clientX: number; clientY: number }) => ({
          x: raw.clientX,
          y: raw.clientY,
        }),
      ),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {
      onDrag,
      onEnd,
    });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    expect(map.dragging.disable).toHaveBeenCalled();
    onMove({
      originalEvent: { clientX: 20, clientY: 0, buttons: 1 },
      latlng: { lat: 2, lng: 2 },
    });
    expect(onDrag).toHaveBeenCalled();

    // The interruption: the window loses the pointer.
    window.dispatchEvent(new Event("blur"));

    // The map takes panning back, and the moved measurement is committed at
    // the position the node actually reached.
    expect(map.dragging.enable).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(latlng);

    // Further moves do nothing: the gesture is over.
    onDrag.mockClear();
    onMove({
      originalEvent: { clientX: 40, clientY: 0, buttons: 0 },
      latlng: { lat: 9, lng: 9 },
    });
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("ends the drag on a move whose button is already up", () => {
    // The release happened over another window and the window did not blur, so
    // only the pointer's own state reveals that the gesture is over.
    const node = {
      on: vi.fn(),
      off: vi.fn(),
      getLatLng: vi.fn(() => ({ lat: 5, lng: 6 })),
      setLatLng: vi.fn(),
    };
    const onDrag = vi.fn();
    const onEnd = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(
        (raw: { clientX: number; clientY: number }) => ({
          x: raw.clientX,
          y: raw.clientY,
        }),
      ),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {
      onDrag,
      onEnd,
    });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    onMove({
      originalEvent: { clientX: 20, clientY: 0, buttons: 1 },
      latlng: { lat: 2, lng: 2 },
    });
    expect(onEnd).not.toHaveBeenCalled();

    onDrag.mockClear();
    onMove({
      originalEvent: { clientX: 60, clientY: 0, buttons: 0 },
      latlng: { lat: 9, lng: 9 },
    });

    expect(map.dragging.enable).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    // The move that revealed the release is not applied.
    expect(onDrag).not.toHaveBeenCalled();
    expect(node.setLatLng).not.toHaveBeenCalledWith({ lat: 9, lng: 9 });
  });

  it("does not turn panning on for a map that had it off", () => {
    // The press takes panning away; the ending gives back only what it took.
    // A map whose dragging was already disabled (another mode, the host's
    // choice) must not come out of a node drag pannable.
    const node = { on: vi.fn(), off: vi.fn(), setLatLng: vi.fn() };
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => false) },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {});
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onUp = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mouseup",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    onUp({ originalEvent: { clientX: 0, clientY: 0 }, latlng: { lat: 1, lng: 1 } });

    expect(map.dragging.disable).toHaveBeenCalled();
    expect(map.dragging.enable).not.toHaveBeenCalled();
  });

  it("refuses a second press while a drag is live", () => {
    const node = { on: vi.fn(), off: vi.fn(), setLatLng: vi.fn() };
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {});
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    onDown({ originalEvent: { clientX: 80, clientY: 80 } });

    // One gesture: the second press must not disable dragging twice or start a
    // session whose restore would never run.
    expect(map.dragging.disable).toHaveBeenCalledTimes(1);
  });

  it("a release with no live gesture changes nothing", () => {
    // A synthetic mouseup, or a mouseup that arrives after the interrupt
    // already ended the drag: there is no session, so there is nothing to
    // restore and no onEnd to report.
    const node = { on: vi.fn(), off: vi.fn(), setLatLng: vi.fn() };
    const onEnd = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, { onEnd });
    setEnabled(true);
    const onUp = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mouseup",
    )?.[1];

    expect(() =>
      onUp({ originalEvent: { clientX: 0, clientY: 0 }, latlng: { lat: 1, lng: 1 } }),
    ).not.toThrow();

    expect(map.dragging.enable).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("ignores a move with no original event", () => {
    // Leaflet can emit a synthetic move with no DOM event behind it; it must
    // not move the node or be read as a release.
    const node = { on: vi.fn(), off: vi.fn(), setLatLng: vi.fn() };
    const onDrag = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, { onDrag });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    onMove({ latlng: { lat: 8, lng: 8 } });

    expect(onDrag).not.toHaveBeenCalled();
    expect(node.setLatLng).not.toHaveBeenCalled();
  });

  it("clears the cursor when disabled, and an ending leaves it cleared", () => {
    // Leaving edit mode mid-drag: the move cursor must stop, and the ending
    // must not put it back for a binding that is no longer enabled.
    const current = { style: { cursor: "" } };
    const node = { on: vi.fn(), off: vi.fn(), getElement: vi.fn(() => current) };
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, {});
    setEnabled(true);
    expect(current.style.cursor).toBe("move");

    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onUp = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mouseup",
    )?.[1];

    onDown({ originalEvent: { clientX: 0, clientY: 0 } });
    setEnabled(false);
    expect(current.style.cursor).toBe("");

    onUp({ originalEvent: { clientX: 0, clientY: 0 }, latlng: { lat: 1, lng: 1 } });
    expect(current.style.cursor).toBe("");
  });

  it("gracefully ignores a synthesized mousedown with no originalEvent", () => {
    const node = { on: vi.fn(), off: vi.fn() };
    const onDrag = vi.fn();
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(),
      dragging: { disable: vi.fn(), enable: vi.fn() },
    };
    const { setEnabled } = bindNodeDrag(node, null, map, { onDrag });
    setEnabled(true);
    const onDown = node.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousedown",
    )?.[1];
    const onMove = map.on.mock.calls.find(
      (call: unknown[]) => call[0] === "mousemove",
    )?.[1];

    onDown({ originalEvent: undefined, latlng: { lat: 1, lng: 1 } });
    expect(map.dragging.disable).not.toHaveBeenCalled();
    // No startPt was set, so a later move must not drag
    onMove({ originalEvent: { clientX: 10, clientY: 0 }, latlng: { lat: 2, lng: 2 } });
    expect(onDrag).not.toHaveBeenCalled();
  });
});

describe("readLatLng", () => {
  const logger = createLogger("MeasureControl");

  it("reads the lng/lat pair with longitude leading", () => {
    expect(Util.readLatLng({ lat: 31.2, lng: 121.5 }, logger)).toEqual([121.5, 31.2]);
  });

  it("reads the latitude/longitude alias", () => {
    expect(Util.readLatLng({ latitude: 31.2, longitude: 121.5 }, logger)).toEqual([
      121.5, 31.2,
    ]);
  });

  it("throws when the point has no coordinate", () => {
    expect(() => Util.readLatLng({}, logger)).toThrow(TypeError);
  });

  it("throws when only one coordinate is present", () => {
    expect(() => Util.readLatLng({ lat: 31.2 }, logger)).toThrow(TypeError);
  });
});

describe("coordText", () => {
  const logger = createLogger("MeasureControl");

  it("reports the pointer's coordinate as the map holds it", () => {
    const map = {} as L.Map;
    expect(Util.coordText(map, { lng: 121.5, lat: 31.2 }, logger)).toBe(
      "121.500000, 31.200000",
    );
  });

  it("reads the latitude/longitude alias", () => {
    const map = {} as L.Map;
    expect(Util.coordText(map, { latitude: 30.0, longitude: 120.0 }, logger)).toBe(
      "120.000000, 30.000000",
    );
  });

  it("rounds to the persisted precision", () => {
    const map = {} as L.Map;
    expect(Util.coordText(map, { lng: 121.987654321, lat: 31.123456789 }, logger)).toBe(
      "121.987654, 31.123457",
    );
  });

  it("does not apply a CRS conversion, so a shifted tile set is reported as seen", () => {
    // The map serves GCJ02 tiles, so its latlng is already offset from WGS84.
    // The readout must echo it unchanged — a WGS84 round trip would move the
    // number the operator is looking at.
    const map = {} as L.Map;
    expect(Util.coordText(map, { lng: 121.51, lat: 31.21 }, logger)).toBe(
      "121.510000, 31.210000",
    );
  });
});

// reverseGeocode is mocked, so the map is never really used; a real Leaflet
// map satisfies the `{ map: L.Map }` parameter structurally with no assertion.
// Dynamic import: a static `leaflet` import would install the real library
// over the suite's `window.L` stub before the other describes run.
const geocodeMgr = async (): Promise<Parameters<typeof Util.geocodeAddress>[0]> => {
  const RealLeaflet = (await import("leaflet")).default;
  const container = document.createElement("div");
  document.body.appendChild(container);
  return { map: RealLeaflet.map(container, { center: [31, 121], zoom: 12 }) };
};

describe("geocodeAddress", () => {
  it("calls reverseGeocode and returns the resolved address", async () => {
    const resolvedAddr = "123 Main St";
    vi.mocked(reverseGeocode).mockReturnValue(Promise.resolve(resolvedAddr));
    const mgr = await geocodeMgr();
    const result = await Util.geocodeAddress(mgr, 121, 31, "en", null);
    expect(reverseGeocode).toHaveBeenCalledWith(mgr.map, 121, 31, "en");
    expect(result).toBe(resolvedAddr);
  });

  it("falls back to the previous address on geocode failure", async () => {
    vi.mocked(reverseGeocode).mockReturnValue(Promise.reject(new Error("offline")));
    const mgr = await geocodeMgr();
    const prev = "fallback address";
    const result = await Util.geocodeAddress(mgr, 121, 31, "en", prev);
    expect(result).toBe(prev);
  });

  it("returns previous address when reverseGeocode returns null", async () => {
    vi.mocked(reverseGeocode).mockReturnValue(
      Promise.resolve(asInvalidInput<string>(null)),
    ); // negative: null result
    const mgr = await geocodeMgr();
    const prev = "fallback address";
    const result = await Util.geocodeAddress(mgr, 121, 31, "en", prev);
    expect(result).toBe(prev);
  });

  it("returns previous when foliplus.reverseGeocode is unavailable", async () => {
    vi.mocked(reverseGeocode).mockReturnValue(Promise.reject(new Error("offline")));
    const mgr = await geocodeMgr();
    const prev = "fallback address";
    const result = await Util.geocodeAddress(mgr, 121, 31, "en", prev);
    expect(result).toBe(prev);
  });
});
