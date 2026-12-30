import { asDouble } from "#test/fixture.js";
import {
  factory,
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
  type RegisterLayerOpts,
  getLayerAlpha,
  setLayerAlpha,
  zFor,
} from "#core/layer/index.js";

beforeEach(resetFactory);

describe("LayerFactory", () => {
  // ── createSurface equivalence ──

  describe("createSurface", () => {
    it("createLayers wrapper delegates to createSurface and returns the layers dialect", () => {
      const wrapperApi = factory.createLayers({
        id: "eq",
        name: "Eq",
        panes: [{ name: "g1" }, { name: "l1", isLabel: true }],
      });
      const handle = factory.createSurface({
        id: "eq",
        name: "Eq",
        content: {
          kind: "layers",
          panes: [{ name: "g1" }, { name: "l1", isLabel: true }],
        },
      });
      const c = handle.content as Extract<typeof handle.content, { kind: "layers" }>;
      // The wrapper returns the handle's content fields plus the shared plumbing.
      expect(Object.keys(wrapperApi).sort()).toEqual(
        Object.keys({
          mainLayer: c.mainLayer,
          addLayer: c.addLayer,
          removeLayer: c.removeLayer,
          clearLayers: c.clearLayers,
          register: handle.register,
          unregister: handle.unregister,
          isRegistered: handle.isRegistered,
          bringToFront: handle.bringToFront,
          dispose: handle.dispose,
        }).sort(),
      );
    });

    it("createCanvas wrapper delegates to createSurface and returns the canvas dialect", () => {
      const wrapperApi = factory.createCanvas({ id: "eq-c", name: "EqC" });
      const handle = factory.createSurface({
        id: "eq-c",
        name: "EqC",
        content: { kind: "canvas" },
      });
      const c = handle.content as Extract<typeof handle.content, { kind: "canvas" }>;
      expect(Object.keys(wrapperApi).sort()).toEqual(
        Object.keys({
          canvas: c.canvas,
          ctx: c.ctx,
          resize: c.resize,
          getSize: c.getSize,
          updatePosition: c.updatePosition,
          register: handle.register,
          unregister: handle.unregister,
          isRegistered: handle.isRegistered,
          dispose: handle.dispose,
          bringToFront: handle.bringToFront,
          setVisible: c.setVisible,
        }).sort(),
      );
    });

    it("layer surface declares paneSpecs with correct role and order", () => {
      const handle = factory.createSurface({
        id: "ps",
        content: {
          kind: "layers",
          panes: [{ name: "base" }, { name: "sub", isLabel: true }, { name: "sub2" }],
        },
      });
      const c = handle.content as Extract<typeof handle.content, { kind: "layers" }>;
      c.addLayer(new window.L.Path(), "sub");
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          paneSpecs: [
            { role: "base", order: 0, name: "base" },
            { role: "sub", order: 1, name: "sub", isLabel: true },
            { role: "sub", order: 2, name: "sub2" },
          ],
        }),
      );
    });

    it("canvas surface creates a canvas element, context, and dedicated pane", () => {
      const handle = factory.createSurface({
        id: "cv",
        content: { kind: "canvas", className: "custom" },
      });
      const c = handle.content as Extract<typeof handle.content, { kind: "canvas" }>;
      expect(c.canvas).toBeInstanceOf(HTMLCanvasElement);
      expect(c.canvas.classList).toContain("foliplus-canvas-layer");
      expect(c.canvas.classList).toContain("custom");
      expect(c.ctx).not.toBeNull();
      expect(handle.dispose).toBeDefined();
      handle.register();
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          canvas: c.canvas,
          paneName: "foliplus-canvas-cv",
        }),
      );
    });
  });

  // ── createSurface: the color dialect ────────────────────────────
  // The third content kind. A solid-color basemap has no Leaflet layer and no
  // drawing API: the surface owns a pane, the pane owns a canvas face, and the
  // whole content model is one value. The interesting part is not the fill but
  // the tile panes — hiding them is this surface's business, and the class it
  // writes lives on a pane that outlives the surface.

  describe("createSurface color", () => {
    const make = (id: string) =>
      factory.createSurface({
        id,
        content: { kind: "color", color: "#3366cc" },
      });
    type ColorContent = Extract<ReturnType<typeof make>["content"], { kind: "color" }>;
    const content = (h: { content: ColorContent }): ColorContent => h.content;

    it("throws when id is missing", () => {
      expect(() =>
        factory.createSurface({
          id: "",
          content: { kind: "color", color: "#3366cc" },
        }),
      ).toThrow("color surface requires an id");
    });

    it("throws when the browser cannot provide a 2d context", () => {
      // Same guard the canvas branch carries: fail loudly at construction
      // rather than return a surface whose fill silently never happens.
      HTMLCanvasElement.prototype.getContext = vi.fn(
        () => null,
      ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      expect(() =>
        factory.createSurface({
          id: "solid",
          content: { kind: "color", color: "#3366cc" },
        }),
      ).toThrow("color surface requires a 2d context");
    });

    it("normalizes a color pane name that would not be a valid element id", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const h = make("solid name");
      h.register();
      expect(map.createPane).toHaveBeenCalledWith("foliplus-color-solid-name");
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("normalized for injection safety"),
      );
      warn.mockRestore();
    });

    it("rollback hides the color face it turned on", () => {
      // preRegister calls setVisible(true); a failed registration owes the
      // inverse, or the face stays visible behind a detached canvas.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: () => {
          throw new Error("role change");
        },
        unregisterLayer: () => true,
        bringLayerToFront: () => {},
        invalidateType: () => {},
      });
      const h = f.createColor({ id: "solid", color: "#3366cc" });

      expect(() => h.register()).toThrow("role change");
      expect(h.isRegistered).toBe(false);
      expect(h.canvas.parentElement).toBeNull();
      expect(h.canvas.classList.contains("hidden")).toBe(true);
      warn.mockRestore();
    });

    it("does not remove a color face another step already detached", () => {
      // faceMounted is true but the face is no longer in the pane: the
      // rollback must skip removeChild (which would throw) and still undo the
      // visibility it turned on.
      let face: HTMLCanvasElement | null = null;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const f = new LayerFactory({
        map,
        panes,
        registerLayer: () => {
          face?.remove();
          throw new Error("role change");
        },
        unregisterLayer: () => true,
        bringLayerToFront: () => {},
        invalidateType: () => {},
      });
      const h = f.createColor({ id: "solid", color: "#3366cc" });
      face = h.canvas;

      expect(() => h.register()).toThrow("role change");
      expect(h.canvas.parentElement).toBeNull();
      expect(h.canvas.classList.contains("hidden")).toBe(true);
      warn.mockRestore();
    });

    it("an unmounted face does not mask the registration error", () => {
      // The color branch runs the same transaction as canvas: refuse the
      // pane, fail the role gate, and only remove a face that landed.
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
        unregisterLayer: () => true,
        bringLayerToFront: () => {},
        invalidateType: () => {},
      });
      const h = f.createColor({ id: "solid", color: "#3366cc" });

      expect(() => h.register()).toThrow("role change");
      expect(h.isRegistered).toBe(false);
      expect(h.canvas.parentElement).toBeNull();
      expect(foreignPane.classList.contains("foliplus-layer-pane")).toBe(false);
      expect(foreignPane.childElementCount).toBe(1);
      warn.mockRestore();
    });

    it("creates no pane before register, then prices the pane at its slot z", () => {
      // The provisional bottom step is retired along with the window it
      // covered: a fresh pane carries Leaflet's default z of 400 — above every
      // basemap — so the pane is not born until register, when its slot
      // already exists and the slot's z can be written at birth.
      const slot = { index: 0, count: 2, role: "base" as const };
      slotOf.mockReturnValue(slot);
      const h = make("solid");
      expect(map._panes["foliplus-color-solid"]).toBeUndefined();
      h.register();
      expect(map._panes["foliplus-color-solid"].style.zIndex).toBe(String(zFor(slot)));
    });

    it("leaves the pane unpriced when there is no registry slot", () => {
      // Same contract as the canvas branch: no registry, no ordering pass, no
      // inline z written — the pane renders at Leaflet's own 400.
      slotOf.mockReturnValue(null);
      const h = make("solid");
      h.register();
      expect(map._panes["foliplus-color-solid"].style.zIndex).toBe("");
    });

    it("resize falls back to devicePixelRatio 1 when the browser reports 0", () => {
      const original = window.devicePixelRatio;
      Object.defineProperty(window, "devicePixelRatio", {
        value: 0,
        configurable: true,
      });
      try {
        const h = make("solid");
        expect(content(h).canvas.width).toBe(800);
      } finally {
        Object.defineProperty(window, "devicePixelRatio", {
          value: original,
          configurable: true,
        });
      }
    });

    it("color face bakes layerAlpha into its fillRect (R11 commit mode)", () => {
      // Default opacityBake is "commit": the factory supplies onOpacity=paint
      // so a slider commit repaints under the baked alpha without CSS.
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
      const h = f.createColor({ id: "solid", color: "#3366cc" });
      h.register();
      const opts = registered.at(-1)!;
      expect(opts.opacityBake).toBe("commit");
      expect(typeof opts.onOpacity).toBe("function");
      // Invoking the hook repaints — the bake helper reads getLayerAlpha.
      setLayerAlpha(h.canvas, 0.5);
      (opts.onOpacity as (v: number) => void)(0.5);
      expect(getLayerAlpha(h.canvas)).toBeCloseTo(0.5);
    });

    it("map move and resize events drive the counter-translate and the face size", () => {
      // Same wiring the canvas dialect carries — the color surface reuses the
      // canvas branch's geometry plumbing, so both map events are pinned here
      // too rather than left to that branch's test.
      const frames: Array<() => void> = [];
      const raf = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        frames.push(() => cb(0));
        return frames.length;
      };
      window.cancelAnimationFrame = () => {};
      try {
        const h = make("solid");
        const handlers = Object.fromEntries(
          map.on.mock.calls.map(([ev, cb]: [any, any]) => [ev, cb]),
        ) as Record<string, () => void>;

        window.L.DomUtil.getPosition = vi.fn(() => ({ x: -30, y: -12 }));
        handlers.move();
        expect(frames).toHaveLength(1);
        frames[0]();
        expect(content(h).canvas.style.left).toBe("30px");
        expect(content(h).canvas.style.top).toBe("12px");

        map.getContainer.mockReturnValue({ clientWidth: 400, clientHeight: 300 });
        handlers.resize();
        expect(content(h).canvas.width).toBe(400);
        expect(content(h).canvas.height).toBe(300);
      } finally {
        window.requestAnimationFrame = raf;
        window.cancelAnimationFrame = cancel;
      }
    });

    it("owns a dedicated color pane and mounts the face in it", () => {
      const h = make("solid");
      h.register();
      expect(map.createPane).toHaveBeenCalledWith("foliplus-color-solid");
      expect(
        content(h).canvas.parentElement?.classList.contains("foliplus-layer-pane"),
      ).toBe(true);
      // A canvas face, not an invented fourth element kind: the geometry
      // plumbing (sizing, counter-translation) is the canvas branch's.
      expect(content(h).canvas).toBeInstanceOf(HTMLCanvasElement);
      expect(content(h).canvas.classList.contains("foliplus-canvas-layer")).toBe(true);
      expect(window.L.svg).not.toHaveBeenCalled();
    });

    it("registers as a base layer carrying the fill, the face, and the pane name", () => {
      const h = make("solid");
      h.register();
      expect(registerLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "solid",
          role: "base",
          color: "#3366cc",
          canvas: content(h).canvas,
          paneName: "foliplus-color-solid",
        }),
      );
    });

    it("ignores a missing tilePane rather than throwing", () => {
      const h = make("solid");
      const c = content(h);
      expect(() => c.setVisible(true)).not.toThrow();
      expect(c.canvas.classList.contains("hidden")).toBe(false);
    });

    it("setColor repaints and the handle reports the live fill", () => {
      const fillRect = vi.fn();
      HTMLCanvasElement.prototype.getContext = asDouble<
        typeof HTMLCanvasElement.prototype.getContext
      >(
        vi.fn(() => ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect,
        })),
      );

      const h = make("solid");
      const paintedAtConstruction = fillRect.mock.calls.length;
      expect(content(h).color).toBe("#3366cc");

      content(h).setColor("#123456");
      expect(fillRect.mock.calls.length).toBe(paintedAtConstruction + 1);
      expect(content(h).color).toBe("#123456");
    });

    it("unregister hides the face and does not touch the shared tile panes", () => {
      // The color surface owns only its own face: visibility is a `hidden`
      // class on the canvas element. Tile pane state was the old mutual
      // exclusion's side effect — first-class basemaps retire it.
      const tilePane = document.createElement("div");
      map._panes["tilePane"] = tilePane;
      const h = make("solid");
      h.register();
      expect(tilePane.classList.contains("foliplus-layer-tile-hidden")).toBe(false);

      h.unregister();
      expect(unregisterLayer).toHaveBeenCalledWith("solid");
      expect(tilePane.classList.contains("foliplus-layer-tile-hidden")).toBe(false);
    });

    it("destroy unbinds, drops the face and the pane, and gives the tiles back", () => {
      const tilePane = document.createElement("div");
      map._panes["tilePane"] = tilePane;
      const h = make("solid");
      const face = content(h).canvas;

      // The leak this guards against: the caller showed the color through
      // `setVisible` but never registered, so `preUnregister` will not run. No
      // pane was allocated either, which is what register-time creation buys.
      content(h).setVisible(true);
      h.dispose();

      expect(map.off).toHaveBeenCalled();
      expect(face.parentElement).toBeNull();
      expect(map._panes["foliplus-color-solid"]).toBeUndefined();
      expect(tilePane.classList.contains("foliplus-layer-tile-hidden")).toBe(false);
    });

    it("destroy unregisters a registered surface too", () => {
      const h = make("solid");
      h.register();
      h.dispose();
      expect(unregisterLayer).toHaveBeenCalledWith("solid");
      expect(h.isRegistered).toBe(false);
      expect(map._panes["foliplus-color-solid"]).toBeUndefined();
    });

    it("dispose is idempotent: a second call does not re-run teardown", () => {
      const h = make("solid");
      h.register();
      h.dispose();
      const offCalls = map.off.mock.calls.length;
      const unregisterCalls = unregisterLayer.mock.calls.length;
      // The color dialect owns a pane, so its dispose is the full teardown
      // (unbind + unregister + release pane). The isDisposed guard makes a
      // second call a no-op — re-running it would re-release an already
      // retired pane.
      expect(() => h.dispose()).not.toThrow();
      expect(map.off.mock.calls.length).toBe(offCalls);
      expect(unregisterLayer.mock.calls.length).toBe(unregisterCalls);
      expect(content(h).canvas.parentElement).toBeNull();
      expect(map._panes["foliplus-color-solid"]).toBeUndefined();
    });

    it("register is idempotent at the callback level", () => {
      const h = make("solid");
      h.register();
      h.register();
      expect(registerLayer).toHaveBeenCalledTimes(1);
    });
  });

  describe("createSurface custom branch", () => {
    it("registers a custom carrier without synthesizing panes", () => {
      const custom = { plugin: "acme" };
      const handle = factory.createSurface({
        id: "third",
        content: { kind: "custom", custom },
      });
      expect(handle.content.kind).toBe("custom");
      expect(handle.content.custom).toBe(custom);
      handle.register();
      expect(registerLayer).toHaveBeenCalledTimes(1);
      const opts = registerLayer.mock.calls[0][0] as {
        kind?: string;
        custom?: unknown;
      };
      expect(opts.kind).toBe("custom");
      expect(opts.custom).toBe(custom);
    });

    it("carries an optional layer alongside the custom payload", () => {
      const layer = {} as L.Layer;
      const handle = factory.createSurface({
        id: "third2",
        content: { kind: "custom", custom: {}, layer },
      });
      expect(handle.isRegistered).toBe(false);
      handle.register();
      expect(handle.isRegistered).toBe(true);
      const opts = registerLayer.mock.calls[0][0] as { layer?: L.Layer | null };
      expect(opts.layer).toBe(layer);
    });

    it("throws on an unhandled surface kind", () => {
      expect(() =>
        factory.createSurface({
          id: "bad",
          content: { kind: "nope" },
        }),
      ).toThrow(/unhandled surface kind/);
    });
  });
});
