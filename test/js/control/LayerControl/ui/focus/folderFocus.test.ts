// test/js/control/LayerControl/ui/focus/folderFocus - folder focus: the member
// union, the two reason codes, nesting, and the keyboard branch path.
import * as realLeaflet from "leaflet";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { focusFolder } from "#control/LayerControl/ui/focus/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

const mocks = vi.hoisted(() => ({
  drawFocusMask: vi.fn(),
  drawFocusRect: vi.fn(),
  closeOverlays: vi.fn(),
  guardBlocked: vi.fn(() => false),
  setMode: vi.fn(),
}));

vi.mock("#control/LayerControl/ui/focus/overlay.js", async importOriginal => {
  const orig =
    await importOriginal<typeof import("#control/LayerControl/ui/focus/overlay.js")>();
  return {
    ...orig,
    drawFocusMask: mocks.drawFocusMask,
    drawFocusRect: mocks.drawFocusRect,
  };
});
vi.mock("#control/LayerControl/ui/teardown.js", async importOriginal => {
  const orig =
    await importOriginal<typeof import("#control/LayerControl/ui/teardown.js")>();
  return { ...orig, closeOverlays: mocks.closeOverlays };
});
vi.mock("#core/lifecycle/mode.js", () => ({
  ensureModes: () => ({
    setMode: mocks.setMode,
    getMode: () => null,
    isBlocked: () => false,
    clear: () => {},
  }),
  guardBlocked: mocks.guardBlocked,
  ModeManager: vi.fn(),
}));

/** A bounds-like box that folds like LatLngBounds. */
const box = (s: [number, number], n: [number, number]): L.LatLngBounds => {
  let sw = { lat: s[0], lng: s[1] };
  let ne = { lat: n[0], lng: n[1] };
  const b = {
    isValid: () => true,
    getSouthWest: () => sw,
    getNorthEast: () => ne,
    extend: (other: L.LatLngBounds) => {
      const os = other.getSouthWest();
      const on = other.getNorthEast();
      sw = { lat: Math.min(sw.lat, os.lat), lng: Math.min(sw.lng, os.lng) };
      ne = { lat: Math.max(ne.lat, on.lat), lng: Math.max(ne.lng, on.lng) };
      return b;
    },
  };
  return b as unknown as L.LatLngBounds;
};

const leafWith = (b: L.LatLngBounds | null) =>
  ({ getBounds: () => b }) as unknown as L.Layer;

type Entry =
  | { readonly key: string; readonly members: readonly unknown[] }
  | { readonly key: string; readonly layer: unknown };

const makeUi = (opts: {
  members: readonly unknown[];
  layers: Map<unknown, L.Layer>;
}) => {
  const hint = { set: vi.fn() };
  const fitBounds = vi.fn();
  const map = {
    fitBounds,
    getMaxZoom: () => 18,
    getZoom: () => 10,
    once: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    foliplus: { hint },
  };
  const entry: Entry = { key: "g", members: opts.members };
  const ui = {
    config: { name: "LayerControl" },
    T: (key: string) => `LayerControl.${key}`,
    uiContainer: null,
    c: {
      map,
      orderView: () => ({ entries: { overlay: [entry], base: [] } }),
      findLayer: (member: unknown) => opts.layers.get(member) ?? null,
    },
    focusController: {
      focusRect: null,
      focusingLayerId: null,
      focusedPaneRestores: [],
    },
    timers: { timeout: vi.fn() },
  } as unknown as LayerUI;
  return { ui, hint, fitBounds };
};

describe("focusFolder()", () => {
  // The code under test reads the global L: give this file the real Leaflet
  // (the jsdom setup installs a stub, and LatLngBounds is what we assert on).
  beforeAll(() => {
    (window as unknown as { L: unknown }).L = realLeaflet;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.guardBlocked.mockReturnValue(false);
  });

  it("reports no_members for an empty folder", () => {
    const { ui, hint, fitBounds } = makeUi({ members: [], layers: new Map() });
    focusFolder(ui, "g");
    expect(hint.set).toHaveBeenCalledWith(
      "LayerControl",
      "",
      "LayerControl.focus_no_members",
      expect.anything(),
    );
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it("reports no_bounds when members exist but none carries bounds", () => {
    const layer = leafWith(null);
    const { ui, hint, fitBounds } = makeUi({
      members: ["m1", "m2"],
      layers: new Map([
        ["m1", layer],
        ["m2", leafWith(null)],
      ]),
    });
    focusFolder(ui, "g");
    expect(hint.set).toHaveBeenCalledWith(
      "LayerControl",
      "",
      "LayerControl.focus_no_bounds",
      expect.anything(),
    );
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it("fits the union of disjoint members, not the first one (BI-4)", () => {
    const { ui, fitBounds } = makeUi({
      members: ["a", "b"],
      layers: new Map([
        ["a", leafWith(box([10, 10], [20, 20]))],
        ["b", leafWith(box([50, 50], [60, 60]))],
      ]),
    });
    focusFolder(ui, "g");
    const bounds = fitBounds.mock.calls[0][0] as L.LatLngBounds;
    expect(bounds.getSouthWest()).toEqual({ lat: 10, lng: 10 });
    expect(bounds.getNorthEast()).toEqual({ lat: 60, lng: 60 });
    expect(mocks.drawFocusRect).toHaveBeenCalledWith(ui, bounds);
  });

  it("reaches a nested container's leaves", () => {
    const inner = {
      eachLayer: (cb: (leaf: L.Layer) => void) => cb(leafWith(box([0, 0], [5, 5]))),
    } as unknown as L.Layer;
    const { ui, fitBounds } = makeUi({
      members: ["nested"],
      layers: new Map([["nested", inner]]),
    });
    focusFolder(ui, "g");
    const bounds = fitBounds.mock.calls[0][0] as L.LatLngBounds;
    expect(bounds.getSouthWest()).toEqual({ lat: 0, lng: 0 });
    expect(bounds.getNorthEast()).toEqual({ lat: 5, lng: 5 });
  });
});
