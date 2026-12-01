// Batch A wiring guard: the private semantic query and declared-diff helpers read
// the same rows and the same single visibility gather as visibilityQueryOf. These
// tests kill a second judgement source (row.layer===null, a second map.hasLayer,
// a second factor gather) and pin that pre-attach is distinct from the stub answer.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerController } from "#control/LayerControl/controller.js";

// Minimal Leaflet surface - mirrors the shape controller.test.ts installs.
class TileLayer {
  options: Record<string, unknown> = { attribution: "© OpenStreetMap" };
  setZIndex = vi.fn();
}

describe("controller semantic wiring", () => {
  let map: any;
  let manager: LayerController;

  beforeEach(() => {
    class Path {
      options = {};
    }

    class Marker {
      getElement() {
        return null;
      }
    }

    class CircleMarker {}

    class Polygon {
      options = {};
    }

    class Polyline {
      options = {};
    }

    class GridLayer {
      options = {};
    }

    class Renderer {}

    const stamp = (() => {
      let id = 0;
      return vi.fn(() => ++id);
    })();
    window.L = {
      Path,
      Marker,
      CircleMarker,
      Polygon,
      Polyline,
      GridLayer,
      Renderer,
      stamp,
      TileLayer,
      layerGroup: vi.fn(() => ({
        addLayer: vi.fn(),
        removeLayer: vi.fn(),
        hasLayer: vi.fn(() => false),
        getLayers: vi.fn(() => []),
        clearLayers: vi.fn(),
        options: {},
      })),
    } as any;
    window.foliplus = { events: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } } as any;
    window.foliplus.core = { layer: {} } as any;
    const makePane = () => {
      const el = document.createElement("div");
      el.style.zIndex = "0";
      return el;
    };
    map = {
      on: vi.fn(),
      off: vi.fn(),
      invalidateSize: vi.fn(),
      eachLayer: vi.fn(),
      hasLayer: vi.fn(() => false),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      closePopup: vi.fn(),
      getZoom: vi.fn(() => 5),
      getMaxZoom: vi.fn(() => 18),
      getMinZoom: vi.fn(() => 0),
      getContainer: vi.fn(() => document.createElement("div")),
      getPane: vi.fn(() => makePane()),
      createPane: vi.fn(() => makePane()),
      _container: document.createElement("div"),
      _layers: {},
      _paneRenderers: {},
      options: { maxZoom: 18 },
      attributionControl: { _attributions: {}, _update: vi.fn() },
    };
    const layer = { getContainer: () => document.createElement("div") };
    manager = new LayerController(map, [
      { id: "overlay1", name: "Points", authorName: "Points", role: "overlay", layer },
      { id: "base1", name: "Tiles", authorName: "Tiles", role: "base", layer: null },
    ]);
    manager.ui = {
      // LayerUI exists from createManager; isLive flips only at attachUI.
      isLive: true,
      uiContainer: document.createElement("div"),
      intentVisible: () => true,
      runtimeStore: {
        getDataRevision: () => 0,
        getFilterFeatures: () => undefined,
        setFilterFeatures: () => undefined,
        getAuthorVisible: () => undefined,
      },
      intentStore: { get: () => undefined },
      focusController: { focusingLayerId: null },
    } as any;
    manager.debouncedEnforce?.cancel?.();
  });

  it("semanticQueryOf reuses visibilityQueryOf once per row (no second judgement)", () => {
    map.hasLayer.mockReturnValue(true);
    // Baseline: the hasLayer reads the single gather itself performs (container
    // and zoom). Clear constructor-era reads first.
    map.hasLayer.mockClear();
    manager.visibilityQueryOf("overlay1");
    manager.visibilityQueryOf("base1");
    const gatherCalls = map.hasLayer.mock.calls.length;
    map.hasLayer.mockClear();

    const gather = vi.spyOn(manager, "visibilityQueryOf");
    const query = (manager as any).semanticQueryOf();
    const result = query.visibilityOf();
    expect(result.visible.map((r: any) => r.id)).toEqual(["overlay1"]);
    expect(result.hidden.map((r: any) => r.id)).toEqual(["base1"]);
    expect(gather).toHaveBeenCalledTimes(2);
    expect(gather).toHaveBeenCalledWith("overlay1");
    expect(gather).toHaveBeenCalledWith("base1");
    // One gather per row and no map.hasLayer reads beyond the gather itself.
    // Expected values are literals, not the spy's own return values: a wrong
    // visibilityQueryOf must fail this test.
    expect(map.hasLayer).toHaveBeenCalledTimes(gatherCalls);
    expect(result.visible[0].visible).toBe(true);
    expect(result.visible[0].reasonCode).toBeNull();
    expect(result.visible[0].onMap).toBe(true);
    expect(result.hidden[0].visible).toBe(false);
    expect(result.hidden[0].reasonCode).toBe("container");
    expect(result.hidden[0].onMap).toBe(false);
    expect((result.visible[0] as any).factors).toBeUndefined();
  });

  it("a late-bound registry row stays consistent with the single gather", () => {
    (window as any).base1 = { getContainer: () => document.createElement("div") };
    try {
      map.hasLayer.mockReturnValue(true);
      expect(manager.visibilityQueryOf("base1")!.factors.container).toBe(true);
      const record = manager.visibilityOf(["base1"])!.visible[0];
      expect(record).toMatchObject({
        id: "base1",
        visible: true,
        onMap: true,
        unresolved: true,
        reasonCode: null,
      });
    } finally {
      delete (window as any).base1;
    }
  });

  it("exposes visibilityOf and diffDeclared as public read methods", () => {
    map.hasLayer.mockReturnValue(true);
    expect(manager.visibilityOf(["overlay1"])!.visible.map(r => r.id)).toEqual([
      "overlay1",
    ]);
    expect(manager.diffDeclared(["overlay1", "ghost"])!).toMatchObject({
      present: [{ id: "overlay1" }],
      missing: ["ghost"],
      unavailable: [],
    });
  });

  it("resolves by author name after rename and narrows cross-role names", () => {
    manager.layerRegistry.get("overlay1")!.name = "Renamed";
    const query = (manager as any).semanticQueryOf();
    expect(query.resolveByName("Points")?.id).toBe("overlay1");
    expect(query.resolveByName("Renamed")?.renamedFrom).toBe("Points");
    expect(query.resolveByName("nope")).toBeNull();
  });

  it("diffDeclaredOf splits present / absent / missing from one query", () => {
    map.hasLayer.mockReturnValue(true);
    const diff = (manager as any).diffDeclaredOf(["overlay1", "base1", "ghost"]);
    expect(diff.present.map((r: any) => r.id)).toEqual(["overlay1"]);
    expect(diff.absent.map((r: any) => r.id)).toEqual(["base1"]);
    expect(diff.missing).toEqual(["ghost"]);
    expect(diff.deleted).toEqual([]);
    expect(diff.unavailable).toEqual([]);
  });

  it("pre-attach (ui exists, panel not attached) has its own answer", () => {
    manager.ui = { ...manager.ui, isLive: false } as any;
    expect((manager as any).semanticQueryOf()).toBeNull();
    expect(manager.visibilityOf(["overlay1"])).toBeNull();
    expect(manager.diffDeclared(["overlay1"])).toBeNull();
  });

  it("no UI (destroyed or stub) also returns null", () => {
    manager.ui = null as any;
    expect((manager as any).semanticQueryOf()).toBeNull();
    expect(manager.diffDeclared(["overlay1"])).toBeNull();
  });
});
