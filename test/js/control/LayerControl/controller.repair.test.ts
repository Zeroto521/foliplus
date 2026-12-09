// test/js/control/LayerControl/controller.repair.test.ts — a throwing rebuild repairs the committed view once.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LayerController } from "#control/LayerControl/controller.js";

describe("LayerController repair effect", () => {
  let manager: LayerController;
  let map: any;

  beforeEach(() => {
    ({ manager, map } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  it("re-derives the committed view and bumps the panel when rebuild throws", () => {
    const id = "repair-layer";
    map.hasLayer.mockReturnValue(false);

    class Marker {
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const marker = new Marker() as any;
    marker.options = {};
    marker.getLatLng = () => ({ lat: 1, lng: 2 });
    manager.registerLayer({ id, name: id, layer: marker } as any);

    const bump = vi.fn();
    (manager as any).ui = { bumpPanelVersion: bump };
    // A throwing logger reaches the repair's own catch: both branches execute.
    (manager as any).log = {
      warn: () => {
        throw new Error("log boom");
      },
    };
    const rebuild = vi
      .spyOn(manager as any, "rebuildPublicView")
      .mockImplementation(() => {
        throw new Error("boom");
      });
    try {
      const outcome = manager.applyCommand({
        type: "request-delete",
        input: { id },
        opts: { persist: false },
      } as any);
      expect(outcome.ok).toBe(true);
      expect(bump).toHaveBeenCalled();
      expect(manager.orderView()).toBeDefined();
    } finally {
      rebuild.mockRestore();
    }
  });
});
