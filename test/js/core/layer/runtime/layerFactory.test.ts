import {
  bringLayerToFront,
  factory,
  invalidateType,
  map,
  panes,
  registerLayer,
  resetFactory,
  unregisterLayer,
} from "./layerFactory.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerFactory, PaneManager } from "#core/layer/index.js";

beforeEach(resetFactory);

describe("LayerFactory", () => {
  // ── createLayers ──

  describe("createLayers", () => {
    it("returns CreateLayersApi with expected methods", () => {
      const api = factory.createLayers({ id: "test", name: "Test" });
      expect(api.mainLayer).toBeDefined();
      expect(typeof api.addLayer).toBe("function");
      expect(typeof api.removeLayer).toBe("function");
      expect(typeof api.clearLayers).toBe("function");
      expect(typeof api.register).toBe("function");
      expect(typeof api.unregister).toBe("function");
      expect(typeof api.isRegistered).toBe("boolean");
      expect(typeof api.bringToFront).toBe("function");
    });

    it("registers via dependency when addLayer triggers", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      api.addLayer(new window.L.Path());
      expect(registerLayer).toHaveBeenCalled();
    });

    it("bringToFront delegates to the injected callback", () => {
      const api = factory.createLayers({ id: "test", name: "Test" });
      api.bringToFront();
      expect(bringLayerToFront).toHaveBeenCalledWith("test");
    });

    it("routes a layer to the named sub-pane via addLayer's second arg", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const labelLayer = new window.L.Marker();
      api.addLayer(labelLayer, "label1");
      expect(labelLayer.options.pane).toBe("label1");
    });

    it("preserves existing options.pane when addLayer omits paneName", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [
          { name: "graph1" },
          { name: "node1" },
          { name: "label1", isLabel: true },
        ],
      });
      // Simulate a layer already routed to node1 (e.g. by mainLayer.addLayer),
      // then re-added without an explicit pane (resortLayers path).
      const nodeLayer = new window.L.Marker();
      nodeLayer.options.pane = "node1";
      api.addLayer(nodeLayer);
      expect(nodeLayer.options.pane).toBe("node1");
    });

    it("marks a layer as isLabel when its pane is declared isLabel: true", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const labelLayer = new window.L.Marker();
      api.addLayer(labelLayer, "label1");
      expect(labelLayer.isLabel).toBe(true);
    });

    it("does not mark isLabel for a pane without isLabel: true (e.g. a node pane)", () => {
      // Three-pane shape: graph / node / label. Only the label pane opts in,
      // so a node-marker must NOT be counted as a label leaf by
      // countFeatureGeometry.
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [
          { name: "graph1" },
          { name: "node1" },
          { name: "label1", isLabel: true },
        ],
      });
      const nodeLayer = new window.L.Path();
      api.addLayer(nodeLayer, "node1");
      expect(nodeLayer.isLabel).toBe(false);
      const labelLayer = new window.L.Marker();
      api.addLayer(labelLayer, "label1");
      expect(labelLayer.isLabel).toBe(true);
    });

    it("does not mark isLabel for a layer in the base pane (index 0)", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const graphLayer = new window.L.Path();
      api.addLayer(graphLayer, "graph1");
      expect(graphLayer.isLabel).toBe(false);
    });

    it("falls through to origAddLayer when no panes declared", () => {
      const api = factory.createLayers({ id: "test", name: "Test" });
      const layer = new window.L.Path();
      api.addLayer(layer);
      expect(layer.options.pane).toBeUndefined();
    });

    it("addLayer with an unknown paneName silently falls through to the base layerGroup", () => {
      // Documenting current behavior, not endorsing it. A mis-spelled pane
      // name (the class of bug that bit MeasureControl's PR #271 where two
      // addLayer calls forgot isNode and silently routed to the base pane)
      // would be nice to catch, but throwing here would kill a live
      // measurement if a caller passes a null/undefined pane. Silent
      // fallback keeps the layer visible on the map; the layer just lands
      // in the wrong sub-pane. If we tighten this to throw, update this test.
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const layer = new window.L.Marker();
      api.addLayer(layer, "does_not_exist");
      // The api.addLayer wrapper does not write options.pane for a name
      // outside subPanes; mainLayer.addLayer then auto-routes to the base
      // sub-pane (subPanes[0]) → the same place a bare addLayer(layer) with
      // no name goes. Documented so a future tightening has a test to
      // update.
      expect(layer.options.pane).toBe("graph1");
      expect(layer.isLabel).toBeUndefined();
    });

    it("addLayer with the base pane name (subPanes[0]) routes to the sub-layer", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const layer = new window.L.Path();
      api.addLayer(layer, "graph1");
      expect(layer.options.pane).toBe("graph1");
      // Graph is index 0 — not a label pane, so isLabel is false.
      expect(layer.isLabel).toBe(false);
    });

    it("addLayer without a paneName defaults to the base pane (subPanes[0])", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const layer = new window.L.Path();
      api.addLayer(layer);
      expect(layer.options.pane).toBe("graph1");
      // No explicit paneName → wrapper skips isLabel; mainLayer routes to base.
      expect(layer.isLabel).toBeUndefined();
    });

    it("mainLayer.addLayer auto-routes a leaf without options.pane to the base sub-layer", () => {
      // Pre-refactor, mainLayer.addLayer(layer) wrote options.pane = graphPane
      // automatically when layer.isLabel was absent. The refactor initially
      // dropped that write, silently breaking the mainLayer.addLayer(poly)
      // contract that browser tests and MeasureControl rely on → the CI run
      // caught it as "assert 'overlayPane' == '__pane_test_graph__'". This
      // test pins the restored auto-route behavior.
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const layer = new window.L.Path();
      expect(layer.options.pane).toBeUndefined();
      api.mainLayer.addLayer(layer);
      expect(layer.options.pane).toBe("graph1");
      // The sub-layer, not mainLayer, now owns the leaf.
      const subLayers: any[] = Array.from(api.mainLayer.getLayers());
      expect(subLayers.length).toBe(2); // graph + label sub-layers
      const graphSub = subLayers.find(g => g.options.pane === "graph1");
      expect(graphSub.hasLayer(layer)).toBe(true);
    });

    it("mainLayer.addLayer honors an explicit options.pane that matches a sub-pane", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const layer = new window.L.Path();
      layer.options.pane = "label1";
      // The wrapper honors a declared `options.pane` when the name is in
      // the factory's declared pane list — no separate flag needed.
      api.mainLayer.addLayer(layer);
      expect(layer.options.pane).toBe("label1");
      const subLayers: any[] = Array.from(api.mainLayer.getLayers());
      const labelSub = subLayers.find(g => g.options.pane === "label1");
      expect(labelSub.hasLayer(layer)).toBe(true);
    });

    it("mainLayer.addLayer routes an unknown options.pane to the base sub-layer", () => {
      // A caller that sets options.pane to a name outside subPanes (a
      // third-party pane, or a stale reference after a rebuild) is routed
      // to the base sub-layer: the leaf is pinned there, no crash.
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      const layer = new window.L.Path();
      layer.options.pane = "__not_ours__";
      api.mainLayer.addLayer(layer);
      // Not directly on mainLayer — it is in the base sub-layer.
      const subLayers: any[] = Array.from(api.mainLayer.getLayers());
      const directOnMain = subLayers.filter(g => g === layer).length;
      expect(directOnMain).toBe(0);
      expect(subLayers.some(g => g.hasLayer(layer))).toBe(true);
    });

    it("notifies onDataChange when graph content changes", () => {
      const onDataChange = vi.fn();
      const f = new LayerFactory({
        map,
        panes,
        registerLayer,
        unregisterLayer,
        bringLayerToFront,
        invalidateType,
        onDataChange,
      });
      const api = f.createLayers({ id: "test", name: "Test", panes: [{ name: "g1" }] });
      const layer = new window.L.Path();
      api.addLayer(layer);
      expect(onDataChange).toHaveBeenCalledWith("test");
      onDataChange.mockClear();
      api.removeLayer(layer);
      expect(onDataChange).toHaveBeenCalledWith("test");
    });

    it("skips onDataChange when featureCountProvider is supplied", () => {
      const onDataChange = vi.fn();
      const f = new LayerFactory({
        map,
        panes,
        registerLayer,
        unregisterLayer,
        bringLayerToFront,
        invalidateType,
        onDataChange,
      });
      const api = f.createLayers({
        id: "measure",
        name: "Measure",
        panes: [{ name: "g1" }],
        featureCountProvider: () => 0,
      });
      const layer = new window.L.Path();
      api.addLayer(layer);
      expect(onDataChange).not.toHaveBeenCalled();
      expect(invalidateType).toHaveBeenCalledWith("measure");
      invalidateType.mockClear();
      api.removeLayer(layer);
      expect(onDataChange).not.toHaveBeenCalled();
      expect(invalidateType).toHaveBeenCalledWith("measure");
    });

    it("notifies onDataChange on clearLayers only when there was content", () => {
      const onDataChange = vi.fn();
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes,
        registerLayer,
        unregisterLayer,
        bringLayerToFront,
        invalidateType,
        onDataChange,
      });
      const api = f.createLayers({ id: "test", name: "Test" });
      api.register();
      api.clearLayers();
      expect(onDataChange).not.toHaveBeenCalled(); // nothing to clear
      const layer = new window.L.Path();
      api.addLayer(layer);
      onDataChange.mockClear();
      api.clearLayers();
      expect(onDataChange).toHaveBeenCalledWith("test");
    });

    it("invalidates the cached type on clearLayers only when there was content", () => {
      // clearLayers is a content-change path like add/remove: it must drop the
      // surface's cached geometry type, or a cleared container would keep its
      // stale type icon until an unrelated invalidation.
      const invalidate = vi.fn();
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes,
        registerLayer,
        unregisterLayer,
        bringLayerToFront,
        invalidateType: invalidate,
      });
      const api = f.createLayers({ id: "test", name: "Test" });
      api.register();
      api.clearLayers();
      expect(invalidate).not.toHaveBeenCalled(); // nothing to clear
      const layer = new window.L.Path();
      api.addLayer(layer);
      invalidate.mockClear();
      api.clearLayers();
      expect(invalidate).toHaveBeenCalledWith("test");
    });

    it("does not notify onDataChange for an empty graph-pane layer on clearLayers", () => {
      const onDataChange = vi.fn();
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes,
        registerLayer,
        unregisterLayer,
        bringLayerToFront,
        invalidateType,
        onDataChange,
      });
      const api = f.createLayers({ id: "test", name: "Test", panes: [{ name: "g1" }] });
      api.register();
      api.clearLayers(); // panes declared but contains no data
      expect(onDataChange).not.toHaveBeenCalled();
    });

    it("does not crash when onDataChange is not provided", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      const layer = new window.L.Path();
      expect(() => api.addLayer(layer)).not.toThrow();
      expect(() => api.removeLayer(layer)).not.toThrow();
    });

    it("invalidates the cached type when graph content changes", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      const layer = new window.L.Path();
      api.addLayer(layer);
      expect(invalidateType).toHaveBeenCalledWith("test");
      invalidateType.mockClear();
      api.removeLayer(layer);
      expect(invalidateType).toHaveBeenCalledWith("test");
    });

    it("removeLayer falls through to origRemoveLayer when not in a sub-layer", () => {
      const api = factory.createLayers({ id: "test", name: "Test" }); // no graph/label pane
      const layer = new window.L.Path();
      api.addLayer(layer); // goes to mainLayer directly
      expect(api.mainLayer.getLayers().length).toBe(1);
      api.removeLayer(layer);
      expect(api.mainLayer.getLayers().length).toBe(0);
    });

    it("clearLayers unregisters when empty", () => {
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes: new PaneManager(map),
        registerLayer: vi.fn(() => null),
        unregisterLayer: unreg,
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({ id: "test", name: "Test" });
      api.register();
      api.clearLayers();
      expect(unreg).toHaveBeenCalledWith("test");
    });

    it("clearLayers removes directly-added content, not just sub-layers", () => {
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes: new PaneManager(map),
        registerLayer: vi.fn(() => null),
        unregisterLayer: unreg,
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({ id: "test", name: "Test" }); // no panes
      api.register();
      api.addLayer(new window.L.Path()); // no sub-layer: straight onto mainLayer
      expect(api.mainLayer.getLayers()).toHaveLength(1);

      api.clearLayers();

      // Leaving the direct layer in the group kept `directCount() > 0`, so
      // unregister refused and the next visibility projection re-added it.
      expect(api.mainLayer.getLayers()).toHaveLength(0);
      expect(unreg).toHaveBeenCalledWith("test");
    });

    it("clearLayers leaves the map untouched when the map does not hold the mainLayer", () => {
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => false) },
        panes: new PaneManager(map),
        registerLayer: vi.fn(),
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      expect(() => api.clearLayers()).not.toThrow();
      expect(map.removeLayer).not.toHaveBeenCalledWith(api.mainLayer);
    });

    it("register() always calls registerLayer (not idempotent at callback level)", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => false) },
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      api.addLayer(new window.L.Path());
      api.register(); // second call → register() always calls registerLayer
      expect(reg).toHaveBeenCalledTimes(2);
    });

    it("unregister is no-op when not registered", () => {
      const api = factory.createLayers({ id: "test", name: "Test" });
      api.unregister();
      expect(unregisterLayer).not.toHaveBeenCalled();
    });

    it("isRegistered tracks state", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      expect(api.isRegistered).toBe(false);
      api.addLayer(new window.L.Path());
      expect(api.isRegistered).toBe(true);
    });

    it("dispose unregisters and leaves the handle terminal", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      api.addLayer(new window.L.Path());
      expect(api.isRegistered).toBe(true);
      api.dispose();
      expect(api.isRegistered).toBe(false);
      expect(unregisterLayer).toHaveBeenCalledWith("test");
    });

    it("dispose twice is a no-op and does not throw", () => {
      const api = factory.createLayers({ id: "test", name: "Test" });
      api.addLayer(new window.L.Path());
      api.dispose();
      const calls = unregisterLayer.mock.calls.length;
      api.dispose();
      expect(api.isRegistered).toBe(false);
      expect(unregisterLayer.mock.calls.length).toBe(calls);
    });

    it("addLayer with L.Path triggers ensureVector for the declared pane", () => {
      const ensureVectorSpy = vi.spyOn(PaneManager.prototype, "ensureVector");
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: vi.fn(),
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      api.addLayer(new window.L.Path(), "graph1");
      expect(ensureVectorSpy).toHaveBeenCalledWith(expect.anything(), "graph1");
      ensureVectorSpy.mockRestore();
    });

    it("forwards styleProvider / styleApply / styleDefaultsProvider to registerLayer", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const styleProvider = () => ({ color: "#f00" });
      const styleApply = vi.fn();
      const styleDefaultsProvider = () => ({ weight: 2 });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
        styleProvider,
        styleApply,
        styleDefaultsProvider,
      });
      api.addLayer(new window.L.Path(), "g1");
      expect(reg).toHaveBeenCalledWith(
        expect.objectContaining({ styleProvider, styleApply, styleDefaultsProvider }),
      );
    });

    it("forwards metaProvider to registerLayer, defaulting to null", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const metaProvider = () => ({ count: 1 });
      const api = f.createLayers({
        id: "test-meta",
        name: "Test",
        panes: [{ name: "g1" }],
        metaProvider,
      });
      api.addLayer(new window.L.Path(), "g1");
      expect(reg).toHaveBeenCalledWith(expect.objectContaining({ metaProvider }));

      // No metaProvider → null
      const api2 = f.createLayers({
        id: "test-nometa",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      api2.addLayer(new window.L.Path(), "g1");
      expect(reg).toHaveBeenCalledWith(expect.objectContaining({ metaProvider: null }));
    });

    it("removeLayer ignores null and undefined entries", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      const layer = new window.L.Path();
      api.addLayer(layer, "g1");
      expect(() => api.removeLayer(layer, null, undefined)).not.toThrow();
      expect(api.mainLayer.getLayers().length).toBe(1);
    });

    it("addLayer skips auto-register when the map already holds the mainLayer", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      api.register();
      reg.mockClear();
      api.addLayer(new window.L.Path(), "g1");
      expect(reg).not.toHaveBeenCalled();
    });

    it("unregister keeps the layer registered while it still holds content", () => {
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes: new PaneManager(map),
        registerLayer: vi.fn(),
        unregisterLayer: unreg,
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      api.register();
      api.addLayer(new window.L.Path(), "g1");
      api.unregister();
      expect(unreg).not.toHaveBeenCalled();
      expect(api.isRegistered).toBe(true);
    });

    it("clearLayers skips onDataChange when featureCountProvider is supplied", () => {
      const onDataChange = vi.fn();
      const f = new LayerFactory({
        map: { ...map, hasLayer: vi.fn(() => true) },
        panes: new PaneManager(map),
        registerLayer: vi.fn(),
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
        onDataChange,
      });
      const api = f.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
        featureCountProvider: () => 0,
      });
      api.addLayer(new window.L.Path(), "g1");
      onDataChange.mockClear();
      api.clearLayers();
      expect(onDataChange).not.toHaveBeenCalled();
    });

    it("routes unknown options.pane to the base sub-layer, not the LayerGroup prototype", () => {
      const protoAddLayer = vi.fn(function (this: unknown) {
        return this;
      });
      window.L.LayerGroup = {
        prototype: {
          addLayer: protoAddLayer,
          removeLayer: vi.fn(function (this: unknown) {
            return this;
          }),
        },
      };
      try {
        const api = factory.createLayers({
          id: "test",
          name: "Test",
          panes: [{ name: "g1" }],
        });
        const layer = new window.L.Path();
        layer.options.pane = "__not_ours__";
        api.mainLayer.addLayer(layer);
        // The wrapper intercepts unknown panes and routes them to the
        // base sub-layer — it never falls through to the prototype.
        expect(protoAddLayer).not.toHaveBeenCalled();
        // The layer is in the base sub-layer, not directly on mainLayer.
        expect(api.mainLayer.getLayers()).not.toContain(layer);
      } finally {
        Reflect.deleteProperty(window.L, "LayerGroup");
      }
    });

    it("routes unknown options.pane to the base sub-layer when L.LayerGroup is undefined", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "g1" }],
      });
      const layer = new window.L.Path();
      layer.options.pane = "__not_ours__";
      api.mainLayer.addLayer(layer);
      // The layer is pinned to the base sub-layer, not directly on mainLayer.
      expect(api.mainLayer.getLayers()).not.toContain(layer);
      const subLayers: any[] = Array.from(api.mainLayer.getLayers());
      expect(subLayers.some(g => g.hasLayer(layer))).toBe(true);
    });
  });
});
