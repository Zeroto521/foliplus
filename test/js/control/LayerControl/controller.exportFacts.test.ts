// test/js/control/LayerControl/controller.exportFacts.test.ts - the v6 pure reads on the real controller.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VisibilityQuery } from "#core/layer/index.js";
import { type LayerController } from "#control/LayerControl/controller.js";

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

  describe("getVisibility", () => {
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
          ancestor: true,
        },
      };
      vi.spyOn(manager, "visibilityQueryOf").mockReturnValue(query);
      const intent = vi.spyOn(manager, "intentVisible");
      expect(manager.getVisibility("overlay1")).toEqual({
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
      expect(manager.getVisibility("ghost")).toBeNull();
      expect(gather).not.toHaveBeenCalled();
    });
  });
});
