// test/js/control/LayerControl/controller.exportFacts.test.ts - the v6 pure reads on the real controller.
import { asLayer } from "#test/core/fixture.js";
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UI_INTENT, type VisibilityQuery } from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

describe("LayerAPI v6 pure reads", () => {
  let manager: LayerController;

  beforeEach(() => {
    ({ manager } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  describe("getExportFacts", () => {
    it("reports registry-derived pure facts, frozen", () => {
      const facts = manager.getExportFacts("overlay1")!;
      const info = manager.layerRegistry.get("overlay1")!;
      expect(facts.id).toBe("overlay1");
      expect(facts.kind).toBe(info.kind);
      // Same fact as the one panes read, not a second derivation.
      expect(facts.panes).toEqual(manager.getLayerPanes("overlay1"));
      expect(facts.canvasPane).toBe(info.canvas ? info.paneName : null);
      expect(Object.isFrozen(facts)).toBe(true);
      expect(Object.isFrozen(facts.panes)).toBe(true);
    });

    it("is null for an unknown id", () => {
      expect(manager.getExportFacts("no-such-id")).toBeNull();
    });

    it("reads panes through the one panes slot", () => {
      const spy = vi.spyOn(manager, "getLayerPanes");
      const facts = manager.getExportFacts("overlay1")!;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith("overlay1");
      expect(facts.panes).toEqual(spy.mock.results[0].value);
    });

    it("carries no runtime handle even for a layer with a carrier", () => {
      const facts = manager.getExportFacts("base1")!;
      expect(facts).not.toHaveProperty("carrier");
      expect(facts).not.toHaveProperty("canvas");
      for (const value of Object.values(facts)) {
        expect(typeof value).not.toBe("function");
      }
    });

    it("reads the first subdomain of an array tile source", () => {
      const id = "tile_array_subdomains";
      // The fixture TileLayer is a minimal GridLayer stand-in, so the URL and
      // the array subdomains are set on the instance directly.
      const layer = new window.L.TileLayer();
      (layer as unknown as { _url: string })._url =
        "https://{s}.example/{z}/{x}/{y}.png";
      layer.options = { ...layer.options, subdomains: ["a", "b"] };
      manager.registerLayer({ id, name: "Tile", layer });
      expect(manager.getExportFacts(id)?.tile?.subdomains).toBe("a");
    });

    it("keeps only the tile options the carrier really declares", () => {
      const id = "tile_options";
      const layer = new window.L.TileLayer();
      (layer as unknown as { _url: string })._url =
        "https://{s}.example/{z}/{x}/{y}.png";
      layer.options = {
        ...layer.options,
        subdomains: "abc",
        tileSize: 256,
        zoomOffset: 2,
        opacity: 0.4,
        minZoom: 3,
        maxZoom: 11,
      };
      manager.registerLayer({ id, name: "Tile", layer });
      expect(manager.getExportFacts(id)?.tile).toEqual({
        urlTemplate: "https://{s}.example/{z}/{x}/{y}.png",
        subdomains: "abc",
        tileSize: 256,
        zoomOffset: 2,
        opacity: 0.4,
        minZoom: 3,
        maxZoom: 11,
      });
    });

    it("omits tile options the carrier does not declare", () => {
      const id = "tile_bare";
      const layer = new window.L.TileLayer();
      (layer as unknown as { _url: string })._url = "https://example/{z}/{x}/{y}";
      layer.options = {};
      manager.registerLayer({ id, name: "Tile", layer });
      expect(manager.getExportFacts(id)?.tile).toEqual({
        urlTemplate: "https://example/{z}/{x}/{y}",
      });
    });

    it("reports the canvas pane only when the layer owns a canvas", () => {
      const canvas = manager.createCanvas({ id: "canvas_probe", name: "Canvas" });
      try {
        canvas.register();
        const info = manager.layerRegistry.get("canvas_probe")!;
        expect(info.canvas).toBeTruthy();
        expect(manager.getExportFacts("canvas_probe")?.canvasPane).toBe(info.paneName);
        // No canvas on this one: the other ternary arm.
        expect(manager.getExportFacts("overlay1")?.canvasPane).toBeNull();
      } finally {
        canvas.destroy();
      }
    });

    it("reports shadow panes only when the shadow sits in a known pane", () => {
      const pane = document.createElement("div");
      const wrapper = document.createElement("div");
      const inPane = document.createElement("span");
      pane.appendChild(wrapper);
      wrapper.appendChild(inPane);
      const carried = new window.L.Marker();
      (carried as unknown as { options: object }).options = {};
      manager.registerLayer({
        id: "shadow_in",
        name: "Shadow in",
        layer: asLayer(carried),
      });
      // After registration: mounting the marker runs Leaflet's `_initIcon`,
      // which rebuilds `_shadow`, so a mock installed before registerLayer
      // would be overwritten.
      (carried as unknown as { _shadow: HTMLElement })._shadow = inPane;
      // The shadow's ancestors hold no registered pane: the walk ends without
      // a name, so the facts carry no shadowPanes key.
      const orphan = document.createElement("span");
      const detached = new window.L.Marker();
      (detached as unknown as { options: object }).options = {};
      manager.registerLayer({
        id: "shadow_out",
        name: "Shadow out",
        layer: asLayer(detached),
      });
      (detached as unknown as { _shadow: HTMLElement })._shadow = orphan;

      vi.spyOn(manager.map, "getPanes").mockReturnValue({
        overlayPane: pane,
      });
      expect(manager.getExportFacts("shadow_in")?.shadowPanes).toEqual(["overlayPane"]);
      expect(manager.getExportFacts("shadow_out")?.shadowPanes).toBeUndefined();
    });
  });

  describe("layerIds", () => {
    it("is one frozen identity per registry revision", () => {
      const ids = manager.layerIds;
      expect(manager.layerIds).toBe(ids);
      expect(Object.isFrozen(ids)).toBe(true);
      expect(ids).toEqual(manager.layerRegistry.layers.map(info => info.id));
      expect(() => (ids as string[]).push("x")).toThrow(TypeError);
    });

    it("changes identity after a structural change", () => {
      const before = manager.layerIds;
      expect(manager.unregisterLayer("overlay1")).toBe(true);
      expect(manager.layerIds).not.toBe(before);
      expect(manager.layerIds).not.toContain("overlay1");
    });
  });

  describe("getVisibilityVerdict", () => {
    it("assembles intentVisible from the factors the query already computed", () => {
      const query: VisibilityQuery = {
        visible: false,
        reason: "visibility.zoom",
        factors: {
          declared: true,
          container: true,
          zoom: false,
          opacity: true,
          filter: true,
        },
      };
      vi.spyOn(manager, "visibilityQueryOf").mockReturnValue(query);
      const intent = vi.spyOn(manager, "intentVisible");
      expect(manager.getVisibilityVerdict("overlay1")).toEqual({
        visible: false,
        intentVisible: true,
        reason: "visibility.zoom",
      });
      // The declared factor is the intent fact: no second intent lookup.
      expect(intent).not.toHaveBeenCalled();
      expect(manager.visibilityQueryOf).toHaveBeenCalledTimes(1);
    });

    it("unknown id is null without gathering factors", () => {
      const gather = vi.spyOn(manager, "visibilityQueryOf");
      expect(manager.getVisibilityVerdict("ghost")).toBeNull();
      expect(gather).not.toHaveBeenCalled();
    });
  });

  describe("dispatch uiIntent", () => {
    it("routes a reveal through the reveal outcome", () => {
      const reveal = vi
        .spyOn(manager, "reveal")
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(false);
      expect(
        manager.dispatch({
          kind: "uiIntent",
          id: "overlay1",
          intent: UI_INTENT.REVEAL,
        }),
      ).toEqual({ ok: true });
      expect(
        manager.dispatch({
          kind: "uiIntent",
          id: "overlay1",
          intent: UI_INTENT.REVEAL,
        }),
      ).toEqual({ ok: false, reason: "dispatch.notAttached" });
      expect(reveal).toHaveBeenCalledTimes(2);
    });

    it("rejects an unknown id and a non-reveal ui intent", () => {
      expect(
        manager.dispatch({
          kind: "uiIntent",
          id: "ghost",
          intent: UI_INTENT.REVEAL,
        }),
      ).toEqual({ ok: false, reason: "dispatch.unknownId" });
      expect(
        manager.dispatch({
          kind: "uiIntent",
          id: "overlay1",
          intent: UI_INTENT.NONE,
        }),
      ).toEqual({ ok: false, reason: "dispatch.unsupportedCommand" });
    });
  });
});
