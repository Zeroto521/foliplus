// test/js/control/LayerControl/controller.transient — the controller half of
// the transient ledger: a transient registration is a paint above the ladder,
// not a member — no row, no doc slot, no intent, no event, no persistence —
// and no public member read can see it.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { Z_INDEX } from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

/** Every localStorage entry, so a test can prove a write did NOT happen. */
const storageSnapshot = (): Array<[string, string | null]> =>
  Array.from({ length: window.localStorage.length }, (_, i) =>
    window.localStorage.key(i),
  )
    .sort()
    .map(key => [key!, window.localStorage.getItem(key!)]);

const plainLayer = () => ({ options: {} });

const markerWithFeature = () => {
  const marker = new (window.L as never as { Marker: new () => object }).Marker() as {
    options?: unknown;
    feature?: unknown;
    getLatLng: () => { lat: number; lng: number };
  };
  marker.options = {};
  marker.feature = { type: "Feature", geometry: { type: "Point" } };
  marker.getLatLng = () => ({ lat: 1, lng: 2 });
  return marker;
};

describe("LayerController transient ledger", () => {
  let manager: LayerController;
  let map: any;

  beforeEach(() => {
    ({ manager, map } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  it("registers a transient paint outside the ladder, the doc and storage", () => {
    const storageBefore = storageSnapshot();
    const nodesBefore = manager.orderDoc.nodes;

    const returned = manager.registerLayer({
      id: "preview",
      name: "Preview",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });

    // No row handle: a transient has no panel row to hand back.
    expect(returned).toBeNull();
    // The ledger owns the id; the ordered ladder does not.
    expect(manager.layerRegistry.get("preview")?.transient).toBe(true);
    expect(manager.layerRegistry.transientSize).toBe(1);
    expect(manager.layers.map(info => info.id)).not.toContain("preview");
    // No public row: view() is the panel's single read surface.
    expect(manager.view().rows.map(row => row.id)).not.toContain("preview");
    // No doc node (no order, no folder, no tombstone) and no storage write.
    expect(manager.orderDoc.nodes).toEqual(nodesBefore);
    expect(manager.orderDoc.nodes["layer:preview"]).toBeUndefined();
    expect(storageSnapshot()).toEqual(storageBefore);
  });

  it("prices a transient above the ladder and below the native panes", () => {
    // Canvas paints: their z is the pane's z, so the price is observable.
    const panes: Record<string, HTMLElement> = {};
    map._panes = panes;
    const paneFor = (name: string) => {
      const pane = panes[name] ?? document.createElement("div");
      pane.classList.add("foliplus-layer-pane");
      return (panes[name] = pane);
    };
    map.getPane = vi.fn((name: string) => panes[name] ?? null);
    map.createPane = vi.fn((name: string) => paneFor(name));
    for (const name of ["popupPane", "tooltipPane", "markerPane"]) paneFor(name);

    manager.registerLayer({
      id: "m1",
      name: "Member",
      canvas: document.createElement("canvas"),
      paneName: "canvas-m1",
    });
    manager.enforceOrder();
    const ordinaryZ = Number(panes["canvas-m1"].style.zIndex);
    const popupBefore = Number(panes.popupPane.style.zIndex);

    manager.registerLayer({
      id: "t1",
      name: "Paint 1",
      transient: true,
      canvas: document.createElement("canvas"),
      paneName: "canvas-t1",
    });
    const firstZ = Number(panes["canvas-t1"].style.zIndex);

    expect(firstZ).toBeGreaterThan(ordinaryZ);
    expect(Number(panes.popupPane.style.zIndex)).toBeGreaterThan(firstZ);
    expect(Number(panes.popupPane.style.zIndex)).toBeGreaterThan(popupBefore);

    // A newer transient is the topmost paint; the older one keeps its price.
    manager.registerLayer({
      id: "t2",
      name: "Paint 2",
      transient: true,
      canvas: document.createElement("canvas"),
      paneName: "canvas-t2",
    });
    const secondZ = Number(panes["canvas-t2"].style.zIndex);
    expect(secondZ).toBe(firstZ + Z_INDEX.STEP);
    expect(Number(panes.popupPane.style.zIndex)).toBeGreaterThan(secondZ);

    // The tail shrinks with the paint: native panes come back down.
    const popupWithTwo = Number(panes.popupPane.style.zIndex);
    expect(manager.unregisterLayer("t2")).toBe(true);
    expect(Number(panes.popupPane.style.zIndex)).toBeLessThan(popupWithTwo);
  });

  it("keeps every public member read blind to a transient id", () => {
    const marker = markerWithFeature();
    manager.registerLayer({
      id: "t1",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: marker,
    });

    // The same marker registered as a member IS visible: the transient gate is
    // what suppresses the read, not the fixture's layer shape.
    manager.registerLayer({
      id: "m1",
      name: "Member",
      role: "overlay",
      layer: markerWithFeature(),
    });

    expect(manager.getLayer("t1")).toBeNull();
    expect(manager.getLayer("m1")).not.toBeNull();
    expect(manager.getStyle("t1")).toBeNull();
    expect(manager.getFeatureCount("t1")).toBeNull();
    expect(manager.extractPoints("t1")).toEqual([]);
    expect(manager.extractPoints("m1")).toHaveLength(1);

    const seen: string[] = [];
    manager.forEachPoint("t1", () => seen.push("t1"));
    manager.forEachPoint("m1", () => seen.push("m1"));
    expect(seen).toEqual(["m1"]);
  });

  it("refuses the public intent writes for a transient id", () => {
    const marker = markerWithFeature();
    manager.registerLayer({
      id: "t1",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: marker,
    });
    const storageBefore = storageSnapshot();

    // Reveal is a panel gesture on a member row; a paint has none.
    expect(manager.reveal("t1")).toBe(false);
    expect(manager.dispatch({ kind: "visibility", id: "t1", visible: false })).toBe(
      false,
    );
    expect(manager.intentVisible("t1")).toBe(true);
    expect(storageSnapshot()).toEqual(storageBefore);
  });

  it("unregisters a transient without announcing or persisting", () => {
    manager.registerLayer({
      id: "t1",
      name: "Paint 1",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });
    manager.registerLayer({
      id: "t2",
      name: "Paint 2",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });
    const storageBefore = storageSnapshot();
    const emitSpy = vi.spyOn(manager.events, "emitSettled");

    expect(manager.unregisterLayer("t1")).toBe(true);

    expect(manager.layerRegistry.has("t1")).toBe(false);
    expect(manager.layerRegistry.transientSize).toBe(1);
    expect(manager.orderDoc.nodes["layer:t1"]).toBeUndefined();
    expect(storageSnapshot()).toEqual(storageBefore);
    // A transient was never announced as a member, so its retirement is not
    // announced either.
    expect(emitSpy.mock.calls.filter(([name]) => name === EVENTS.LAYER_CHANGE)).toEqual(
      [],
    );
  });

  it("degrades deleteLayer to unregister for a transient id", () => {
    manager.registerLayer({
      id: "t1",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });
    expect(manager.deleteLayer("t1")).toBe(true);
    expect(manager.layerRegistry.has("t1")).toBe(false);
    // The owner may paint again under the same id: delete left no tombstone.
    expect(
      manager.registerLayer({
        id: "t1",
        name: "Paint again",
        role: "overlay",
        transient: true,
        layer: plainLayer(),
      }),
    ).toBeNull();
    expect(manager.layerRegistry.get("t1")?.transient).toBe(true);
  });

  it("re-registers a transient in place and refuses a ledger switch", () => {
    manager.registerLayer({
      id: "t1",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });
    manager.registerLayer({
      id: "t2",
      name: "Paint 2",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });

    manager.registerLayer({
      id: "t1",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: plainLayer(),
    });
    // One entry, same ordinal: a re-registration replaces content, it does not
    // append a second paint.
    expect(manager.layerRegistry.transientSize).toBe(2);
    expect(manager.layerRegistry.transientItems.map(info => info.id)).toEqual([
      "t2",
      "t1",
    ]);

    // One id, one ledger — switching is a caller bug, refused before mutation.
    manager.registerLayer({
      id: "m1",
      name: "Member",
      role: "overlay",
      layer: plainLayer(),
    });
    expect(() =>
      manager.registerLayer({
        id: "m1",
        name: "Member",
        role: "overlay",
        transient: true,
        layer: plainLayer(),
      }),
    ).toThrow();
    expect(() =>
      manager.registerLayer({
        id: "t1",
        name: "Paint",
        role: "overlay",
        transient: false,
        layer: plainLayer(),
      }),
    ).toThrow();
    // Omitting the flag is not a contradiction: a re-registration keeps the
    // id's lifetime ledger.
    expect(
      manager.registerLayer({
        id: "t1",
        name: "Paint",
        role: "overlay",
        layer: plainLayer(),
      }),
    ).toBeNull();
    expect(manager.layerRegistry.get("m1")?.transient).toBe(false);
    expect(manager.layerRegistry.get("t1")?.transient).toBe(true);
  });

  it("refuses a transient base-role registration", () => {
    expect(() =>
      manager.registerLayer({
        id: "basemap",
        name: "Paint",
        role: "base",
        transient: true,
        layer: plainLayer(),
      }),
    ).toThrow();
    expect(manager.layerRegistry.has("basemap")).toBe(false);
  });
});
