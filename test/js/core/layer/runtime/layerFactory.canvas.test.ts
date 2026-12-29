import { asDouble, asInvalidInput } from "../../../fixture.js";
import {
  bringLayerToFront,
  factory,
  invalidateType,
  map,
  panes,
  registerLayer,
  resetFactory,
  slotOf,
  unregisterLayer,
} from "./layerFactory.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LayerFactory,
  type LayerRecord,
  type LayerRegistry,
  PaneManager,
  type RegisterLayerOpts,
  zFor,
} from "#core/layer/index.js";

beforeEach(resetFactory);

describe("LayerFactory", () => {
  // ── createCanvas ──

  describe("createCanvas", () => {
    it("returns CanvasHandle with expected methods", () => {
      const api = factory.createCanvas({ id: "canvas_test", name: "Canvas" });
      expect(api.canvas).toBeInstanceOf(HTMLCanvasElement);
      expect(typeof api.resize).toBe("function");
      expect(typeof api.getSize).toBe("function");
      expect(typeof api.updatePosition).toBe("function");
      expect(typeof api.register).toBe("function");
      expect(typeof api.unregister).toBe("function");
      expect(typeof api.isRegistered).toBe("boolean");
      expect(typeof api.dispose).toBe("function");
      expect(typeof api.bringToFront).toBe("function");
      expect(typeof api.setVisible).toBe("function");
    });

    it("throws when id is missing", () => {
      // negative: a declaration without id is outside the declared shape;
      // createCanvas must refuse it at runtime, not silently register.
      expect(() =>
        factory.createCanvas(
          asInvalidInput<Parameters<typeof factory.createCanvas>[0]>({}),
        ),
      ).toThrow("createCanvas requires an id");
    });

    it("throws when the browser cannot provide a 2d context", () => {
      HTMLCanvasElement.prototype.getContext = vi.fn(
        () => null,
      ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      expect(() => factory.createCanvas({ id: "canvas_test" })).toThrow(
        "createCanvas requires a 2d context",
      );
    });

    it("forwards opacityBake and onOpacity into the registration (R11)", () => {
      const registered: RegisterLayerOpts[] = [];
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: opts => {
          registered.push(opts);
          return null;
        },
        unregisterLayer: () => true,
        bringLayerToFront: () => {},
        invalidateType: () => {},
      });
      const onOpacity = vi.fn();
      f.createCanvas({
        id: "heat",
        opacityBake: "redraw",
        onOpacity,
      }).register();
      const opts = registered.at(-1)!;
      expect(opts.opacityBake).toBe("redraw");
      expect(opts.onOpacity).toBe(onOpacity);
    });

    it("refuses to mount the canvas face into a foreign-content pane", () => {
      // The canvas pane name is derived from the id; a pane of that name that
      // already paints foreign content is somebody else's carrier — mountFace
      // must abort (no class stamp, no canvas appended, face not registered
      // as mounted) instead of adopting the foreign pane.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const foreignPane = document.createElement("div");
      foreignPane.appendChild(document.createElement("canvas"));
      map.createPane.mockImplementation(() => foreignPane);
      map.getPane.mockImplementation(() => foreignPane);

      const api = factory.createCanvas({ id: "canvas_test", name: "Canvas" });
      api.register();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("not acquireable; face not mounted"),
      );
      expect(foreignPane.classList.contains("foliplus-layer-pane")).toBe(false);
      warn.mockRestore();
    });

    it("an unmounted face does not mask the registration error", () => {
      // P2-1: the pane is refused (facePane stays null), then registerLayer
      // throws the controller's role gate. The rollback must not dereference
      // the pane it never acquired: the caller sees the role error, not a
      // TypeError from the cleanup, and the surface stays retryable.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const foreignPane = document.createElement("div");
      foreignPane.appendChild(document.createElement("canvas"));
      map.createPane.mockImplementation(() => foreignPane);
      map.getPane.mockImplementation(() => foreignPane);

      const gate = vi.fn(() => {
        throw new Error("role change");
      });
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: gate,
        unregisterLayer,
        bringLayerToFront,
        invalidateType,
      });
      const api = f.createCanvas({ id: "canvas_test" });

      expect(() => api.register()).toThrow("role change");
      expect(api.isRegistered).toBe(false);
      expect(api.canvas.parentElement).toBeNull();
      // The refused pane was never adopted or written to.
      expect(foreignPane.classList.contains("foliplus-layer-pane")).toBe(false);
      expect(foreignPane.childElementCount).toBe(1);

      // Not terminal: the next register() runs the whole transaction again.
      expect(() => api.register()).toThrow("role change");
      expect(gate).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });

    it("a failed postRegister unregisters the entry it already committed", () => {
      // postRegister runs after registerLayer succeeded. Its failure must not
      // leave a registry entry whose surface reports "not registered" and
      // paints nothing — the compensation list drops the entry and the face.
      const committed = asDouble<LayerRecord>({ id: "canvas_test" });
      const unreg = vi.fn(() => true);
      const register = vi.fn((opts: RegisterLayerOpts) => {
        opts.onCommitted?.(committed);
        return null;
      });
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: register,
        unregisterLayer: unreg,
        bringLayerToFront: () => {},
        invalidateType: () => {},
        registry: () =>
          asInvalidInput<LayerRegistry>({
            get: (id: string) => (id === "canvas_test" ? committed : undefined),
          }),
        slotOf: () => {
          throw new Error("slot boom");
        },
      });
      const api = f.createCanvas({ id: "canvas_test" });

      expect(() => api.register()).toThrow("slot boom");
      expect(register).toHaveBeenCalledTimes(1);
      expect(unreg).toHaveBeenCalledWith("canvas_test");
      expect(api.isRegistered).toBe(false);
      expect(api.canvas.parentElement).toBeNull();
      expect(api.canvas.classList.contains("hidden")).toBe(true);

      // No authority survives the failed attempt: a later unregister cannot
      // touch whatever now owns the id.
      api.unregister();
      expect(unreg).toHaveBeenCalledTimes(1);
    });

    it("a throwing cleanup cannot mask the original registration error", () => {
      // finalize isolates the compensations: the entry drop may throw, but
      // the mount rollback still runs and the caller keeps the postRegister
      // error rather than the cleanup's.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const committed = asDouble<LayerRecord>({ id: "canvas_test" });
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: opts => {
          (opts as { onCommitted?: (entry: unknown) => void }).onCommitted?.(committed);
          return null;
        },
        unregisterLayer: () => {
          throw new Error("unregister boom");
        },
        bringLayerToFront: () => {},
        invalidateType: () => {},
        registry: () =>
          asInvalidInput<LayerRegistry>({
            get: (id: string) => (id === "canvas_test" ? committed : undefined),
          }),
        slotOf: () => {
          throw new Error("slot boom");
        },
      });
      const api = f.createCanvas({ id: "canvas_test" });

      expect(() => api.register()).toThrow("slot boom");
      expect(api.isRegistered).toBe(false);
      expect(api.canvas.parentElement).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("register rollback step"),
        expect.any(Error),
      );
      warn.mockRestore();
    });

    it("fails closed when the committed lease no longer owns the id", () => {
      // P2-1b: the controller can return normally after a subscriber retired
      // this entry and installed a same-id replacement inside the notify (the
      // retired path returns null, it does not throw). The token — not a
      // registry read-back — is the lease, and a mismatched registry means the
      // surface never owned the id: unmount the face, report "not registered",
      // and hold no authority, so an outer unregister cannot delete the
      // replacement by bare id.
      const committed = asDouble<LayerRecord>({ id: "canvas_test" });
      const replacement = asDouble<LayerRecord>({
        id: "canvas_test",
        name: "Replacement",
      });
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: opts => {
          (opts as { onCommitted?: (entry: unknown) => void }).onCommitted?.(committed);
          return null;
        },
        unregisterLayer: unreg,
        bringLayerToFront: () => {},
        invalidateType: () => {},
        registry: () => asInvalidInput<LayerRegistry>({ get: () => replacement }),
        slotOf: () => {
          throw new Error("postRegister must not run after a fail-closed lease");
        },
      });
      const api = f.createCanvas({ id: "canvas_test" });

      // No throw: the controller's retired path is a normal return, and the
      // surface only declines to claim ownership.
      expect(() => api.register()).not.toThrow();
      expect(unreg).not.toHaveBeenCalled();
      expect(api.isRegistered).toBe(false);
      expect(api.canvas.parentElement).toBeNull();
      expect(api.canvas.classList.contains("hidden")).toBe(true);

      // No authority survives: the replacement keeps the id even after the
      // failed surface is unregistered again.
      api.unregister();
      expect(unreg).not.toHaveBeenCalled();
    });

    it("reports a throwing fail-closed unmount instead of masking it", () => {
      // The fail-closed branch above returns normally. If the unmount itself
      // throws, finalize must still run its reporter (the warn is the only
      // observer of the failed cleanup) and the caller must keep the
      // fail-closed answer rather than the rollback error.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const committed = asDouble<LayerRecord>({ id: "canvas_test" });
      const replacementEntry = asDouble<LayerRecord>({
        id: "canvas_test",
        name: "Replacement",
      });
      const originalEnsure = panes.ensurePane.bind(panes);
      const ensureSpy = vi
        .spyOn(panes, "ensurePane")
        .mockImplementation((...args: unknown[]) => {
          const result = originalEnsure(...args) as {
            pane: HTMLElement | null;
            renderer: unknown;
          };
          if (result.pane) {
            // The face is mounted but cannot be taken out again: `contains`
            // still claims it, `removeChild` is the failing step.
            result.pane.contains = () => true;
            result.pane.removeChild = () => {
              throw new Error("unmount boom");
            };
          }
          return result;
        });
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: opts => {
          (opts as { onCommitted?: (entry: unknown) => void }).onCommitted?.(committed);
          return null;
        },
        unregisterLayer: () => true,
        bringLayerToFront: () => {},
        invalidateType: () => {},
        registry: () => asInvalidInput<LayerRegistry>({ get: () => replacementEntry }),
        slotOf: () => {
          throw new Error("postRegister must not run after a fail-closed lease");
        },
      });
      const api = f.createCanvas({ id: "canvas_test" });

      expect(() => api.register()).not.toThrow();
      expect(api.isRegistered).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("register fail-closed step"),
        expect.any(Error),
      );
      ensureSpy.mockRestore();
      warn.mockRestore();
    });

    it("a token-less lease does not delete a same-id replacement", () => {
      // A caller that wires no commit sink cannot prove it owns the id. The
      // surface may report registered (legacy contract for a bare
      // `registerLayer`), but unregister must fail closed: a replacement that
      // owns the id now must survive.
      const replacement = asDouble<LayerRecord>({ id: "canvas_test" });
      const registry = { get: vi.fn(() => replacement) };
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: () => null,
        unregisterLayer: unreg,
        bringLayerToFront: () => {},
        invalidateType: () => {},
        registry: () => asInvalidInput<LayerRegistry>(registry),
      });
      const api = f.createCanvas({ id: "canvas_test" });
      api.register();
      expect(api.isRegistered).toBe(true);

      api.unregister();

      expect(unreg).not.toHaveBeenCalled();
      expect(api.isRegistered).toBe(false);
      expect(api.canvas.classList.contains("hidden")).toBe(true);
    });

    it("normalizes a pane name that would not be a valid element id", () => {
      // The pane name reaches Leaflet's createPane as both an element id and a
      // CSS class, so disallowed runs collapse to '-' rather than being
      // dropped — the pane stays recognisable and the caller's own id is left
      // untouched.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      factory.createCanvas({ id: "canvas name" }).register();
      expect(map.createPane).toHaveBeenCalledWith("foliplus-canvas-canvas-name");
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("normalized for injection safety"),
      );
      warn.mockRestore();
    });

    it("bringToFront delegates to the injected callback", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.bringToFront();
      expect(bringLayerToFront).toHaveBeenCalledWith("canvas_test");
    });

    it("register calls registerLayer with correct opts", () => {
      const api = factory.createCanvas({ id: "canvas_test", name: "My Canvas" });
      api.register();
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "canvas_test",
          name: "My Canvas",
          role: "overlay",
          kind: "canvas",
        }),
      );
    });

    it("register forwards source / updatedAt / meta provenance", () => {
      const meta = { "Source layer": "Stores", "Aggregation field": "sales" };
      const api = factory.createCanvas({
        id: "canvas_test",
        source: "stores.geojson",
        updatedAt: 1700000000000,
        meta,
      });
      api.register();
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "canvas_test",
          source: "stores.geojson",
          updatedAt: 1700000000000,
          meta,
        }),
      );
    });

    it("register adds className when provided", () => {
      const api = factory.createCanvas({ id: "canvas_test", className: "my-canvas" });
      expect(api.canvas.classList.contains("my-canvas")).toBe(true);
    });

    it("register is idempotent", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createCanvas({ id: "canvas_test" });
      api.register();
      api.register();
      expect(reg).toHaveBeenCalledTimes(1);
    });

    it("unregister clears canvas and calls unregisterLayer", () => {
      const unreg = vi.fn(() => true);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: vi.fn(),
        unregisterLayer: unreg,
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const api = f.createCanvas({ id: "canvas_test" });
      api.register();
      api.unregister();
      expect(unreg).toHaveBeenCalledWith("canvas_test");
    });

    it("unregister is no-op when not registered", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.unregister();
      expect(unregisterLayer).not.toHaveBeenCalled();
    });

    it("isRegistered tracks state", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      expect(api.isRegistered).toBe(false);
      api.register();
      expect(api.isRegistered).toBe(true);
      api.unregister();
      expect(api.isRegistered).toBe(false);
    });

    it("destroy unbinds events and removes canvas", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.register();
      api.dispose();
      expect(map.off).toHaveBeenCalled();
      expect(unregisterLayer).toHaveBeenCalledWith("canvas_test");
      expect(api.canvas.parentElement).toBeNull();
    });

    it("dispose is idempotent: a second call does not re-run teardown", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.register();
      api.dispose();
      const offCalls = map.off.mock.calls.length;
      const unregisterCalls = unregisterLayer.mock.calls.length;
      // The release half is guarded by the isDisposed flag: a second dispose
      // must be a no-op, or it would re-run map/registry teardown and try to
      // release a pane that is already gone.
      expect(() => api.dispose()).not.toThrow();
      expect(map.off.mock.calls.length).toBe(offCalls);
      expect(unregisterLayer.mock.calls.length).toBe(unregisterCalls);
      expect(api.canvas.parentElement).toBeNull();
      expect(map._panes["foliplus-canvas-canvas_test"]).toBeUndefined();
    });

    it("setVisible toggles hidden class", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.setVisible(false);
      expect(api.canvas.classList.contains("hidden")).toBe(true);
      api.setVisible(true);
      expect(api.canvas.classList.contains("hidden")).toBe(false);
    });

    it("mounts the canvas in a dedicated foliplus-layer-pane", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      expect(api.canvas.parentElement).toBeNull();
      api.register();
      const pane = api.canvas.parentElement;
      expect(pane?.classList.contains("foliplus-layer-pane")).toBe(true);
      expect(map.createPane).toHaveBeenCalledWith("foliplus-canvas-canvas_test");
    });

    it("uses the generic foliplus-canvas-layer class, not a component class", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      expect(api.canvas.classList.contains("foliplus-canvas-layer")).toBe(true);
      expect(api.canvas.classList.contains("foliplus-heatmap-canvas")).toBe(false);
    });

    it("keeps no SVG renderer on the canvas pane", () => {
      factory.createCanvas({ id: "canvas_test" }).register();
      expect(window.L.svg).not.toHaveBeenCalled();
      expect(map["foliplus_renderer_foliplus-canvas-canvas_test"]).toBeUndefined();
    });

    it("registers with paneName so enforceOrder can z-order the pane", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.register();
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({ paneName: "foliplus-canvas-canvas_test" }),
      );
    });

    it("creates no pane before register, then prices the pane at its slot z", () => {
      const slot = { index: 2, count: 4, role: "overlay" as const };
      slotOf.mockReturnValue(slot);
      const api = factory.createCanvas({ id: "canvas_test" });
      const paneName = "foliplus-canvas-canvas_test";
      // The pane is not born at createCanvas: a fresh pane carries Leaflet's
      // default z of 400 — above every basemap — until the ordering pass
      // catches up. Deferring creation to register removes that window.
      expect(map._panes[paneName]).toBeUndefined();
      api.register();
      expect(map._panes[paneName].style.zIndex).toBe(String(zFor(slot)));
    });

    it("leaves the pane unpriced when there is no registry slot", () => {
      // The lightweight LayerApi has no registry and no ordering pass, so
      // nothing prices the pane: the inline z stays empty and the pane renders
      // at Leaflet's own z of 400. That is the value a bare canvas overlay
      // belongs at when no ladder manages it (the same tier as overlayPane) —
      // and the value the PR that retired the provisional bottom step had to
      // pick for this path too.
      slotOf.mockReturnValue(null);
      const api = factory.createCanvas({ id: "canvas_test" });
      api.register();
      expect(map._panes["foliplus-canvas-canvas_test"].style.zIndex).toBe("");
    });

    it("destroy removes the dedicated pane from the Leaflet registry", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      api.register();
      const paneName = "foliplus-canvas-canvas_test";
      expect(map._panes[paneName]).toBeTruthy();
      api.dispose();
      expect(api.canvas.parentElement).toBeNull();
      expect(map._panes[paneName]).toBeUndefined();
    });

    it("resize and getSize work with mock container", () => {
      const api = factory.createCanvas({ id: "canvas_test" });
      const size = api.getSize();
      expect(size.width).toBe(800);
      expect(size.height).toBe(600);
    });

    it("resize falls back to devicePixelRatio 1 when the browser reports 0", () => {
      const original = window.devicePixelRatio;
      Object.defineProperty(window, "devicePixelRatio", {
        value: 0,
        configurable: true,
      });
      try {
        const api = factory.createCanvas({ id: "test" });
        api.resize();
        expect(api.canvas.width).toBe(800);
      } finally {
        Object.defineProperty(window, "devicePixelRatio", {
          value: original,
          configurable: true,
        });
      }
    });

    it("map move and resize events drive the counter-translate and the resize", () => {
      // throttleRaf coalesces through requestAnimationFrame, so the frame is
      // captured here instead of awaited. No change to the shared map mock: the
      // registered handler is read back out of it and invoked directly.
      const frames: Array<() => void> = [];
      const raf = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        frames.push(() => cb(0));
        return frames.length;
      };
      window.cancelAnimationFrame = () => {};
      try {
        const api = factory.createCanvas({ id: "canvas_test" });
        const handlers = Object.fromEntries(
          map.on.mock.calls.map(([ev, cb]: [any, any]) => [ev, cb]),
        ) as Record<string, () => void>;

        window.L.DomUtil.getPosition = vi.fn(() => ({ x: -30, y: -12 }));
        handlers.move();
        expect(frames).toHaveLength(1);
        frames[0]();
        expect(api.canvas.style.left).toBe("30px");
        expect(api.canvas.style.top).toBe("12px");

        map.getContainer.mockReturnValue({ clientWidth: 400, clientHeight: 300 });
        handlers.resize();
        expect(api.canvas.width).toBe(400);
        expect(api.canvas.height).toBe(300);
      } finally {
        window.requestAnimationFrame = raf;
        window.cancelAnimationFrame = cancel;
      }
    });

    it("removeLayer routes from the sub-layer when present", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }],
      });
      const layer = new window.L.Path();
      api.addLayer(layer, "graph1");
      api.removeLayer(layer);
      // layer should be removed from the sub-layer, not the mainLayer directly
      const mainLayer = api.mainLayer;
      // mainLayer still has the sub-layer (container), but the path was removed from it
      expect(mainLayer.getLayers().length).toBe(1); // sub-layer remains
    });

    it("removeLayer routes from the label sub-layer when pinned there", () => {
      const api = factory.createLayers({
        id: "test",
        name: "Test",
        panes: [{ name: "graph1" }, { name: "label1", isLabel: true }],
      });
      const labelLayer = new window.L.Marker();
      api.addLayer(labelLayer, "label1");
      expect(api.isRegistered).toBe(true);
      api.removeLayer(labelLayer);
      // Label layer was removed from the label sub-layer; registered stays true
      // (removeLayer does not auto-unregister; only clearLayers does)
      expect(api.isRegistered).toBe(true);
    });

    it("passes iconSvg to registerLayer", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const iconSvg = '<svg viewBox="0 0 4 4"><rect width="2" height="2"/></svg>';
      const api = f.createLayers({
        id: "test",
        name: "Test",
        iconSvg,
        panes: [{ name: "g1" }],
      });
      api.addLayer(new window.L.Path(), "g1");
      expect(reg).toHaveBeenCalledWith(expect.objectContaining({ iconSvg }));
    });

    it("forwards getBounds to registerLayer", () => {
      const reg = vi.fn(() => null);
      const f = new LayerFactory({
        map,
        panes: new PaneManager(map),
        registerLayer: reg,
        unregisterLayer: vi.fn(),
        bringLayerToFront: vi.fn(),
        invalidateType: vi.fn(),
      });
      const getBounds = () => null;
      const api = f.createCanvas({ id: "test", getBounds });
      api.register();
      expect(reg).toHaveBeenCalledWith(expect.objectContaining({ getBounds }));
    });
  });
});
