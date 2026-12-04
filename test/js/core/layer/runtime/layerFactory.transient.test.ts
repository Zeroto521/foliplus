// test/js/core/layer/runtime/layerFactory.transient — the factory forwards the
// transient flag to the registry and prices a transient face from its virtual
// slot (born above every ordinary entry, never at Leaflet's default z).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerFactory, PaneManager, zForEntry } from "#core/layer/index.js";

describe("LayerFactory transient entries", () => {
  let factory: LayerFactory;
  let map: any;
  let registerLayer: ReturnType<typeof vi.fn>;
  let slotOf: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    class TileLayer {
      options = { attribution: "© OSM" };
    }

    class Path {
      options: Record<string, unknown> = {};
    }

    class Marker {
      options: Record<string, unknown> = {};
    }
    window.L.TileLayer = TileLayer;
    window.L.Path = Path;
    window.L.Marker = Marker;
    window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
    const stamp = (() => {
      let id = 0;
      return vi.fn(() => ++id);
    })();
    window.L.stamp = stamp;
    window.L.layerGroup = vi.fn(() => {
      const children: any[] = [];
      const grp: any = {
        addLayer: vi.fn((layer: any) => {
          children.push(layer);
          return grp;
        }),
        removeLayer: vi.fn((layer: any) => {
          const i = children.indexOf(layer);
          if (i !== -1) children.splice(i, 1);
          return grp;
        }),
        hasLayer: vi.fn((layer: any) => children.includes(layer)),
        getLayers: vi.fn(() => children),
        clearLayers: vi.fn(() => {
          children.length = 0;
          return grp;
        }),
        eachLayer: vi.fn((cb: any) => children.forEach(cb)),
        options: {},
      };
      return grp;
    });
    window.L.DomUtil = { getPosition: vi.fn(() => ({ x: 0, y: 0 })) };
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
    })) as any;

    map = {
      on: vi.fn(),
      off: vi.fn(),
      hasLayer: vi.fn(() => false),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
      getPane: vi.fn(() => null),
      createPane: vi.fn(() => document.createElement("div")),
      getPanes: vi.fn(() => ({ mapPane: document.createElement("div") })),
      _container: document.createElement("div"),
    };

    registerLayer = vi.fn(() => null);
    slotOf = vi.fn(() => ({ index: 0, count: 3, role: "overlay" as const }));
    factory = new LayerFactory({
      map,
      panes: new PaneManager(map),
      registerLayer: registerLayer as any,
      unregisterLayer: vi.fn(() => true),
      bringLayerToFront: vi.fn(),
      invalidateType: vi.fn(),
      slotOf: slotOf as any,
    });
  });

  it("forwards transient to registerLayer for a layers surface", () => {
    const api = factory.createLayers({ id: "measure-preview", transient: true });
    api.register();

    expect(registerLayer).toHaveBeenCalledTimes(1);
    expect(registerLayer.mock.calls[0][0]).toMatchObject({
      id: "measure-preview",
      transient: true,
    });
  });

  it("registers an ordinary surface with transient false", () => {
    const api = factory.createLayers({ id: "roads" });
    api.register();
    expect(registerLayer.mock.calls[0][0]).toMatchObject({ transient: false });
  });

  it("forwards transient to registerLayer for a canvas surface", () => {
    const api = factory.createCanvas({ id: "highlight", transient: true });
    api.register();
    expect(registerLayer.mock.calls[0][0]).toMatchObject({
      id: "highlight",
      transient: true,
    });
  });

  it("prices a transient canvas face from its virtual slot at birth", () => {
    const slot = {
      index: 0,
      count: 2,
      role: "overlay" as const,
      transient: true,
      transientIndex: 0,
      transientCount: 1,
    };
    slotOf.mockReturnValue(slot);
    const api = factory.createCanvas({ id: "highlight", transient: true });
    api.register();

    expect(api.canvas.parentElement).not.toBeNull();
    expect(api.canvas.parentElement!.style.zIndex).toBe(String(zForEntry(slot)));
  });

  it("keeps a transient face above an ordinary one", () => {
    slotOf.mockImplementation((id: string) =>
      id === "highlight"
        ? {
            index: 0,
            count: 1,
            role: "overlay" as const,
            transient: true,
            transientIndex: 0,
            transientCount: 1,
          }
        : { index: 0, count: 1, role: "overlay" as const },
    );
    const ordinary = factory.createCanvas({ id: "heat" });
    ordinary.register();
    const transient = factory.createCanvas({ id: "highlight", transient: true });
    transient.register();

    const ordinaryZ = Number(ordinary.canvas.parentElement!.style.zIndex);
    const transientZ = Number(transient.canvas.parentElement!.style.zIndex);
    expect(transientZ).toBeGreaterThan(ordinaryZ);
  });
});
