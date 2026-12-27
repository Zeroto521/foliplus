// test/js/control/LayerControl/controller.count — point extraction and feature counts.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { filterHostOf, initFixture } from "./ui/fixture.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { GEOM_TYPE } from "#core/layer/index.js";
import * as layerMod from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";

describe("LayerController", () => {
  let manager: LayerController;
  let map: any;

  beforeEach(() => {
    ({ manager, map } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  // ── traverse / extractPoints ──

  it("extractPoints returns empty array for non-existent layer", () => {
    expect(manager.extractPoints("nonexistent")).toEqual([]);
  });

  it("extractPoints collects markers with features", () => {
    class Marker {
      feature?: { type: string; properties?: Record<string, unknown> };
      getLatLng?: () => { lat: number; lng: number };
      options: Record<string, unknown> = {};
      isLabel?: boolean;
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const marker = new Marker();
    marker.feature = { type: "Feature" };
    marker.getLatLng = () => ({ lat: 1, lng: 2 });
    marker.options = {};
    manager.map.hasLayer.mockReturnValue(false);
    manager.registerLayer({
      id: "pts",
      name: "Pts",
      layer: {
        eachLayer: (cb: (l: unknown) => void) => cb(marker),
        options: {},
      },
    });
    const pts = manager.extractPoints("pts");
    expect(pts).toEqual([{ lat: 1, lng: 2, marker }]);
  });

  it("forEachPoint walks markers without extracting coordinates", () => {
    // The lazy twin of extractPoints: field scans only read the marker, so
    // the traversal must not allocate {lat, lng, marker} or call getLatLng.
    class Marker {
      feature?: { type: string; properties?: Record<string, unknown> };
      getLatLng?: () => { lat: number; lng: number };
      options: Record<string, unknown> = {};
      isLabel?: boolean;
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const first = new Marker();
    first.feature = { type: "Feature" };
    first.getLatLng = vi.fn(() => ({ lat: 1, lng: 2 }));
    first.options = {};
    const second = new Marker();
    second.feature = { type: "Feature" };
    second.getLatLng = vi.fn(() => ({ lat: 3, lng: 4 }));
    second.options = {};
    manager.map.hasLayer.mockReturnValue(false);
    manager.registerLayer({
      id: "lazy",
      name: "Lazy",
      layer: {
        eachLayer: (cb: (l: unknown) => void) => {
          cb(first);
          cb(second);
          cb(first);
        },
        options: {},
      },
    });

    const seen: unknown[] = [];
    manager.forEachPoint("lazy", marker => seen.push(marker));

    // Both markers reached the callback, and no coordinate extraction paid.
    expect(seen).toContain(first);
    expect(seen).toContain(second);
    expect(first.getLatLng).not.toHaveBeenCalled();
    expect(second.getLatLng).not.toHaveBeenCalled();
  });

  it("extractPoints excludes label markers (no double-counting)", () => {
    class Marker {
      feature?: { type: string; properties?: Record<string, unknown> };
      getLatLng?: () => { lat: number; lng: number };
      options: Record<string, unknown> = {};
      isLabel?: boolean;
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const data = new Marker();
    data.feature = { type: "Feature" };
    data.getLatLng = () => ({ lat: 1, lng: 2 });
    data.options = {};
    const label = new Marker();
    label.feature = { type: "Feature" };
    label.getLatLng = () => ({ lat: 9, lng: 9 });
    label.options = {};
    label.isLabel = true;
    manager.map.hasLayer.mockReturnValue(false);
    manager.registerLayer({
      id: "el",
      name: "El",
      layer: {
        eachLayer: (cb: (l: unknown) => void) => {
          cb(data);
          cb(label);
        },
        options: {},
      },
    });
    const pts = manager.extractPoints("el");
    expect(pts).toEqual([{ lat: 1, lng: 2, marker: data }]);
  });

  it("extractPoints rejects a plain Marker without .feature while the icon and count stay point", () => {
    // The geometry family and the count are capability facts: a plain Marker
    // (no .feature) is point geometry, so the layer's icon is point and the
    // count includes it. `.feature` only gates consumable point features
    // (extractPoints / Heatmap / export), so extractPoints rejects the bare
    // Marker while accepting the one WITH .feature.
    class Marker {
      feature?: { type: string; properties?: Record<string, unknown> };
      getLatLng?: () => { lat: number; lng: number };
      options: Record<string, unknown> = {};
      isLabel?: boolean;
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const plain = new Marker(); // no .feature
    plain.getLatLng = () => ({ lat: 1, lng: 2 });
    plain.options = {};
    const consumed = new Marker();
    consumed.feature = { type: "Feature", properties: {} };
    consumed.getLatLng = () => ({ lat: 3, lng: 4 });
    consumed.options = {};
    manager.map.hasLayer.mockReturnValue(false);
    manager.registerLayer({
      id: "mixed",
      name: "Mixed",
      layer: {
        eachLayer: (cb: (l: unknown) => void) => {
          cb(plain);
          cb(consumed);
        },
        options: {},
      },
    });
    // count treats both as points (count==2), but extractPoints returns only
    // the consumable one — the count-vs-consumable contract held, and the
    // icon now agrees with the geometry family (point) instead of unknown.
    expect(manager.getFeatureCount("mixed")).toBe(2);
    expect(manager.getLayerType("mixed")).toBe(GEOM_TYPE.POINT);
    const pts = manager.extractPoints("mixed");
    expect(pts.length).toBe(1);
    expect(pts[0].marker).toBe(consumed);
  });

  it("extractPoints skips leaves that are not point markers", () => {
    // A line leaf is a legitimate child of a registered group, but it has no
    // latlng — the guard drops it instead of calling getLatLng on it.
    const line = new window.L.Polyline();
    line.options = {};
    manager.map.hasLayer.mockReturnValue(false);
    manager.registerLayer({
      id: "lines",
      name: "Lines",
      layer: {
        eachLayer: (cb: (l: unknown) => void) => {
          cb(line);
        },
        options: {},
      },
    });
    expect(manager.extractPoints("lines")).toEqual([]);
  });

  describe("getFeatureCount", () => {
    // Build a leaf that looks like a real Leaflet layer (has options) so
    // registerLayer's discoverChildPanes does not fail, and that carries
    // the constructor identity forEachLeaf's instanceof checks need.
    const makeLeaf = (ctor: any, extra: Record<string, unknown> = {}) =>
      Object.assign(Object.create(ctor.prototype), {
        options: {},
        // A detached leaf has no element yet, and pinLateContent reads it.
        getElement: () => null,
        ...extra,
      });
    const wrap = (...leaves: unknown[]) => ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    });

    beforeEach(() => {
      manager.map.hasLayer.mockReturnValue(false);
    });

    it("returns undefined for a base layer (id exists, no countable features)", () => {
      manager.registerLayer({
        id: "b1",
        name: "B",
        layer: { options: {} },
        role: "base",
      });
      expect(manager.getFeatureCount("b1")).toBe(null);
    });

    it("returns null for an unknown layer id (not found)", () => {
      expect(manager.getFeatureCount("ghost")).toBe(null);
    });

    it("returns undefined for a canvas/unknown layer without a provider", () => {
      manager.registerLayer({ id: "c1", name: "Canvas", layer: { options: {} } });
      expect(manager.getFeatureCount("c1")).toBe(null);
    });

    it("prefers the third-party featureCountProvider over forEachLeaf", () => {
      const provider = vi.fn(() => 999);
      manager.registerLayer({
        id: "pv",
        name: "PV",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      expect(manager.getFeatureCount("pv")).toBe(999);
      expect(provider).toHaveBeenCalledTimes(1);
    });

    it("passes featureCountProvider through createLayerInfo (survives registration)", () => {
      const provider = vi.fn(() => 7);
      manager.registerLayer({
        id: "surv",
        name: "Surv",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      const li = manager.layerRegistry.get("surv");
      expect(typeof li?.featureCountProvider).toBe("function");
      expect(manager.getFeatureCount("surv")).toBe(7);
    });

    it("logs an error when featureCountProvider throws", () => {
      const provider = vi.fn(() => {
        throw new Error("provider boom");
      });
      const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      manager.registerLayer({
        id: "boom",
        name: "Boom",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      expect(manager.getFeatureCount("boom")).toBe(null);
      expect(logSpy).toHaveBeenCalled();
      expect(logSpy.mock.calls[0][0]).toContain("featureCountProvider threw");
      logSpy.mockRestore();
    });

    it("counts polygons in a feature group via forEachLeaf fallback", () => {
      const layer = wrap(makeLeaf(window.L.Polygon), makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "poly", name: "Poly", layer });
      expect(manager.getFeatureCount("poly")).toBe(2);
    });

    it("counts all markers, including markers without feature", () => {
      // A plain folium.Marker() has no .feature; both markers are data points
      // by their getLatLng capability, with or without a feature envelope.
      const getLatLng = () => ({ lat: 1, lng: 2 });
      const m1 = makeLeaf(window.L.Marker, { feature: {}, getLatLng });
      const m2 = makeLeaf(window.L.Marker, { getLatLng });
      const layer = wrap(m1, m2);
      manager.registerLayer({ id: "mk", name: "Mk", layer });
      expect(manager.getFeatureCount("mk")).toBe(2);
      expect(manager.getLayerType("mk")).toBe(GEOM_TYPE.POINT);
    });

    it("returns undefined for a registered layer whose findLayer resolves to nothing", () => {
      manager.registerLayer({ id: "absent", name: "Absent" });
      expect(manager.getFeatureCount("absent")).toBe(null);
    });

    it("recomputes an uncached undefined count when the content arrives later", () => {
      // The first read happens before the layer has a meaningful count (the
      // content is still loading, or the provider has nothing yet). Caching
      // that undefined would make the stale "no count" sticky: a later read,
      // after the content arrives WITHOUT a version bump, must recompute and
      // return the real count instead of the cached undefined.
      let count: number | null | undefined = undefined;
      manager.registerLayer({
        id: "late",
        name: "Late",
        layer: { options: {} },
        featureCountProvider: () => count as number,
      });
      expect(manager.getFeatureCount("late")).toBe(null);
      count = 3;
      expect(manager.getFeatureCount("late")).toBe(3);
    });

    it("forgets the count cache on unregister (no unbounded map growth)", () => {
      const provider = vi.fn(() => 5);
      manager.registerLayer({
        id: "gone",
        name: "Gone",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      expect(manager.getFeatureCount("gone")).toBe(5);
      // The count was cached (a number), so the cache answers for the id
      // without re-asking the provider.
      expect(manager.getFeatureCount("gone")).toBe(5);
      expect(provider).toHaveBeenCalledTimes(1);
      manager.unregisterLayer("gone");
      // forgetCount deletes both maps' entries for the departed id, so a
      // re-add recomputes and a long session does not grow them forever.
      manager.registerLayer({
        id: "gone",
        name: "Gone",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      expect(manager.getFeatureCount("gone")).toBe(5);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(layerMod.revisionStore.get("layer:gone", manager.map)).toBe(0);
    });

    it("counts only data features when a label sub-group is nested under mainLayer", () => {
      const dataPoly = makeLeaf(window.L.Polygon);
      const labelPoly = makeLeaf(window.L.Polygon);
      (labelPoly as unknown as { isLabel: boolean }).isLabel = true;
      const labelGroup = {
        options: {},
        eachLayer: (cb: (l: unknown) => void) => cb(labelPoly),
      };
      const mainLayer = wrap(dataPoly, labelGroup);
      manager.registerLayer({ id: "nested", name: "Nested", layer: mainLayer });
      expect(manager.getFeatureCount("nested")).toBe(1);
    });
  });

  describe("feature count cache", () => {
    const makeLeaf = (ctor: any, extra: Record<string, unknown> = {}) =>
      Object.assign(Object.create(ctor.prototype), {
        options: {},
        getElement: () => null,
        ...extra,
      });
    const wrap = (...leaves: unknown[]) => ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    });
    let walkSpy: any;

    beforeEach(() => {
      manager.map.hasLayer.mockReturnValue(false);
      walkSpy = vi.spyOn(layerMod, "countFeatureGeometry");
    });

    afterEach(() => {
      walkSpy.mockRestore();
    });

    it("caches: a second read of an unchanged layer does not re-walk", () => {
      const layer = wrap(makeLeaf(window.L.Polygon), makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "c1", name: "C", layer });
      expect(manager.getFeatureCount("c1")).toBe(2);
      const walksAfterFirst = walkSpy.mock.calls.length;
      expect(manager.getFeatureCount("c1")).toBe(2);
      expect(walkSpy.mock.calls.length).toBe(walksAfterFirst);
    });

    it("content change (invalidateType) invalidates the cached count", () => {
      const layer = wrap(makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "c2", name: "C", layer });
      expect(manager.getFeatureCount("c2")).toBe(1);
      manager.invalidateType("c2");
      expect(manager.getFeatureCount("c2")).toBe(1);
      expect(walkSpy.mock.calls.length).toBe(2);
    });

    it("style change does not re-walk (single-source invalidation)", () => {
      const layer = wrap(makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "c3", name: "C", layer });
      expect(manager.getFeatureCount("c3")).toBe(1);
      // A style change (setVisible / setOpacity) does not bump the count
      // version — only invalidateType and refreshCount do.
      manager.setVisible("c3", false);
      manager.getFeatureCount("c3");
      expect(walkSpy.mock.calls.length).toBe(1);
    });

    it("style event (LAYER_STYLE_CHANGED) does not invalidate the cache", () => {
      // A style event must NOT bump the count version — only content
      // changes (LAYER_CONTENT_CHANGED) do. If someone rewires the
      // invalidation to LAYER_SHOWN_CHANGED/LAYER_STYLE_CHANGED, this goes red.
      const layer = wrap(makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "c5", name: "C", layer });
      expect(manager.getFeatureCount("c5")).toBe(1);
      ensureEvents(map).emit(EVENTS.LAYER_STYLE_CHANGED, { id: "c5" });
      expect(manager.getFeatureCount("c5")).toBe(1);
      expect(walkSpy.mock.calls.length).toBe(1);
    });

    it("hidden (map membership) change keeps the cached count", () => {
      // Membership / HIDDEN-class flips are visibility, not geometry. Publish
      // the semantic change through the bus the visibility pipeline uses; no
      // count-version bump may happen, so the cached count must still be served
      // and the next read must not re-walk.
      const layer = wrap(makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "hid", name: "H", layer });
      expect(manager.getFeatureCount("hid")).toBe(1);
      expect(walkSpy.mock.calls.length).toBe(1);
      manager.map.hasLayer.mockReturnValue(false);
      ensureEvents(map).emit(EVENTS.LAYER_SHOWN_CHANGED, {
        id: "hid",
        kind: "vector",
      });
      expect(manager.getFeatureCount("hid")).toBe(1);
      expect(walkSpy.mock.calls.length).toBe(1);
    });

    it("zoom change keeps the cached count (policy flips are not content)", () => {
      // A zoomend re-projects effectiveShown (intent AND in-range policy). No
      // geometry changes, so the content version must stay put. Fire the real
      // map event through the registered handler; emitting an unrelated bus
      // event would not exercise the zoom path.
      const layer = wrap(makeLeaf(window.L.Polygon));
      manager.registerLayer({ id: "zm", name: "Z", layer });
      expect(manager.getFeatureCount("zm")).toBe(1);
      const zoomHandlers = map.on.mock.calls
        .filter((call: unknown[]) => call[0] === "zoomend")
        .map((call: unknown[]) => call[1]);
      expect(zoomHandlers.length).toBeGreaterThan(0);
      for (const handler of zoomHandlers) handler();
      expect(manager.getFeatureCount("zm")).toBe(1);
      expect(walkSpy.mock.calls.length).toBe(1);
    });

    it("refreshCount (provider data change) invalidates the cached count", () => {
      const provider = vi.fn(() => 5);
      manager.registerLayer({
        id: "c4",
        name: "C",
        layer: { options: {} },
        featureCountProvider: provider,
      });
      expect(manager.getFeatureCount("c4")).toBe(5);
      expect(provider).toHaveBeenCalledTimes(1);
      manager.refreshCount("c4");
      expect(manager.getFeatureCount("c4")).toBe(5);
      expect(provider).toHaveBeenCalledTimes(2);
    });

    it("perf probe: a style-only rebuild does not re-walk 20x5k layers", () => {
      // 20 layer groups x 5000 polygon leaves. The first read walks each
      // tree once (20 walks = 100k leaf visits); a style-only change (no
      // content bump) must serve every row from the cache — 0 new walks.
      const N_LAYERS = 20;
      const N_LEAVES = 5000;
      for (let i = 0; i < N_LAYERS; i++) {
        const leaves = Array.from({ length: N_LEAVES }, () =>
          makeLeaf(window.L.Polygon),
        );
        manager.registerLayer({
          id: `perf${i}`,
          name: `Perf${i}`,
          layer: wrap(...leaves),
        });
      }
      // First build: one walk per layer.
      for (let i = 0; i < N_LAYERS; i++) {
        expect(manager.getFeatureCount(`perf${i}`)).toBe(N_LEAVES);
      }
      const walksAfterBuild = walkSpy.mock.calls.length;
      expect(walksAfterBuild).toBe(N_LAYERS);
      // Style-only rebuild (a folder checkbox toggle): no content bump.
      // Every row reads the cache — no new walks.
      for (let i = 0; i < N_LAYERS; i++) {
        expect(manager.getFeatureCount(`perf${i}`)).toBe(N_LEAVES);
      }
      expect(walkSpy.mock.calls.length).toBe(walksAfterBuild);
    });
  });

  describe("refreshCount", () => {
    it("emits LAYER_CONTENT_CHANGED for a registered overlay layer", () => {
      manager.map.hasLayer.mockReturnValue(false);
      manager.registerLayer({ id: "rc1", name: "RC", layer: { options: {} } });
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.refreshCount("rc1");
      expect(handler).toHaveBeenCalledWith(
        { id: "rc1" },
        {
          origin: { kind: "programmatic", via: "self" },
          revision: expect.any(Number),
        },
      );
    });

    it("does not emit for a base layer", () => {
      manager.map.hasLayer.mockReturnValue(false);
      manager.registerLayer({
        id: "b1",
        name: "B",
        layer: { options: {} },
        role: "base",
      });
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.refreshCount("b1");
      expect(handler).not.toHaveBeenCalled();
    });

    it("emits without touching the cached type; invalidation belongs to the content-change path", () => {
      manager.map.hasLayer.mockReturnValue(false);
      const poly = Object.assign(Object.create(window.L.Polygon.prototype), {
        options: {},
      });
      const polyLayer = {
        options: {},
        eachLayer: (cb: (l: unknown) => void) => cb(poly),
      };
      manager.registerLayer({ id: "rt", name: "RT", layer: polyLayer });
      expect(manager.getLayerType("rt")).toBe(GEOM_TYPE.POLYGON);
      // refreshCount is emit-only: LayerFactory invalidates on add/remove/clear,
      // so a caller that mutates geometry must invalidateType itself. The
      // snapshot survives a bare count notification.
      manager.refreshCount("rt");
      const layerInfo = manager.layerRegistry.get("rt");
      expect(layerInfo?.type).toBe(GEOM_TYPE.POLYGON);
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.refreshCount("rt");
      expect(handler).toHaveBeenCalledWith(
        { id: "rt" },
        {
          origin: { kind: "programmatic", via: "self" },
          revision: expect.any(Number),
        },
      );
      manager.invalidateType("rt");
      expect(manager.layerRegistry.get("rt")?.type).toBeNull();
    });

    it("ignores an unknown layer id", () => {
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.refreshCount("ghost");
      expect(handler).not.toHaveBeenCalled();
      expect(layerMod.revisionStore.get("layer:ghost", manager.map)).toBe(0);
    });

    it("notifyDataChanged is the single layer revision bump and publishes the content-change event", () => {
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.registerLayer({ id: "alpha-rev", name: "Alpha", layer: { options: {} } });
      manager.notifyDataChanged("alpha-rev");
      expect(layerMod.revisionStore.get("layer:alpha-rev", manager.map)).toBe(1);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(
        { id: "alpha-rev" },
        {
          origin: { kind: "programmatic", via: "self" },
          revision: expect.any(Number),
        },
      );
      manager.notifyDataChanged("alpha-rev");
      expect(layerMod.revisionStore.get("layer:alpha-rev", manager.map)).toBe(2);
    });

    it("the count cache follows the funnel revision, not a private version map", () => {
      let count = 2;
      manager.registerLayer({
        id: "cnt-rev",
        name: "Count",
        layer: { options: {} },
        featureCountProvider: () => count,
      });
      expect(manager.getFeatureCount("cnt-rev")).toBe(2);
      count = 7;
      expect(manager.getFeatureCount("cnt-rev")).toBe(2); // cached at same revision
      manager.notifyDataChanged("cnt-rev");
      expect(manager.getFeatureCount("cnt-rev")).toBe(7);
      expect(layerMod.revisionStore.get("layer:cnt-rev", manager.map)).toBeGreaterThan(
        0,
      );
    });

    it("refreshCount is one bump and one content event", () => {
      const bus = map.foliplus!.events;
      const handler = vi.fn();
      bus.on(EVENTS.LAYER_CONTENT_CHANGED, handler);
      manager.registerLayer({ id: "once-rev", name: "Once", layer: { options: {} } });
      manager.refreshCount("once-rev");
      expect(layerMod.revisionStore.get("layer:once-rev", manager.map)).toBe(1);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(
        { id: "once-rev" },
        {
          origin: { kind: "programmatic", via: "self" },
          revision: expect.any(Number),
        },
      );
    });

    it("a provider count change repaints the row once", () => {
      const { manager: m } = initFixture({
        data: [
          {
            id: "dyn",
            name: "Dyn",
            role: "overlay",
            featureCountProvider: () => 1,
          },
        ],
      });
      // The count handler repaints the row; the content-funnel handler must
      // not repaint it again for the same fact.
      const count = vi.spyOn(m.ui!.c, "getFeatureCount");
      m.refreshCount("dyn");
      expect(count).toHaveBeenCalledTimes(1);
      // A direct funnel call must repaint too: if the narrow handler ignored
      // its origin (or the origin were always REFRESH), this would be 0.
      const origins: Array<string | undefined> = [];
      m.events.on(
        EVENTS.LAYER_CONTENT_CHANGED,
        (_p: unknown, meta?: { origin?: { kind?: string } }) =>
          origins.push(meta?.origin?.kind),
      );
      count.mockClear();
      m.notifyDataChanged("dyn");
      expect(count).toHaveBeenCalledTimes(1);
      expect(origins).toEqual(["programmatic"]);
    });

    it("notifyDataChanged bumps the content revision and replays the filter", () => {
      const { manager: m, ui } = initFixture({
        data: [{ id: "dyn", name: "Dyn", role: "overlay" }],
      });
      const cascade = vi.spyOn(filterHostOf(m), "contentChanged");
      const revision = ui.c.filterCache.getRevision("dyn");

      m.notifyDataChanged("dyn");

      // One funnel: the revision the filter snapshot is keyed by moved and the
      // cascade was asked to replay the committed filter before the terminal
      // event.
      expect(ui.c.filterCache.getRevision("dyn")).toBeGreaterThan(revision);
      expect(cascade).toHaveBeenCalledWith("dyn");
    });
    it("countChanged re-derives the row count DOM without a full-panel invalidation", () => {
      // The count column is a pure derivation of getFeatureCount through the
      // terminal event's narrow row repaint. A full invalidateDerived would add
      // a whole-panel walk for no count-column gain.
      let count = 1;
      const { manager: m, ui } = initFixture({
        data: [
          {
            id: "dyn",
            name: "Dyn",
            role: "overlay",
            featureCountProvider: () => count,
          },
        ],
      });
      const rowCount = (): string =>
        (
          ui.uiContainer!.querySelector(
            `[${CONST.DATA.LAYER_ID}="dyn"] .${CONST.CLASSES.COUNT_COL}`,
          ) as HTMLElement
        ).textContent?.trim() ?? "";
      const derived = vi.spyOn(m, "invalidateDerived");
      expect(rowCount()).toBe("1");

      count = 5;
      m.notifyDataChanged("dyn");

      expect(rowCount()).toBe("5");
      expect(derived).not.toHaveBeenCalled();
    });

    it("keeps the count handler out of the content funnel (injected RED)", () => {
      // R3: the count half may only reach counts.notifyDataChanged. A re-entry into
      // filterHost/contentChanged would double-project, so the scan forbids it
      // in both the count module and the controller's countChanged body.
      const funnelRefs = (src: string): string[] =>
        src
          .split(/\r?\n/)
          .filter(
            line =>
              !line.trim().startsWith("//") &&
              /\b(contentChanged|filterHost)\b/.test(line),
          );
      const countSrc = readFileSync(
        resolve(process.cwd(), "foliplus/js/control/LayerControl/domain/count.ts"),
        "utf8",
      );
      expect(funnelRefs(countSrc)).toEqual([]);
      expect(funnelRefs(`${countSrc}\nthis.contentChanged(id);\n`)).not.toEqual([]);
      const controllerSrc = readFileSync(
        resolve(process.cwd(), "foliplus/js/control/LayerControl/controller.ts"),
        "utf8",
      );
      const start = controllerSrc.indexOf("notifyDataChanged(layerId: string): void {");
      expect(start).toBeGreaterThan(-1);
      const body = controllerSrc.slice(start, controllerSrc.indexOf("}", start));
      expect(body).toContain("this.contentChange.notify(layerId)");
      expect(funnelRefs(body)).toEqual([]);
    });
  });
});
