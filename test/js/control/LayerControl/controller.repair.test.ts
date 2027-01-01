// test/js/control/LayerControl/controller.repair.test.ts — a throwing rebuild repairs the committed view once.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { makeDerivedUI } from "./ui/fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerController } from "#control/LayerControl/controller.js";
import { NO_OP_ENV } from "#control/LayerControl/env.js";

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
      options: Record<string, unknown> = {};
      getLatLng?: () => { lat: number; lng: number };
      getElement() {
        return null;
      }
    }
    window.L.Marker = Marker;
    const marker = new Marker();
    marker.options = {};
    marker.getLatLng = () => ({ lat: 1, lng: 2 });
    manager.registerLayer({ id, name: id, layer: marker });

    const bump = vi.fn();
    manager.ui = makeDerivedUI({ bumpPanelVersion: bump });
    // A throwing logger reaches the repair's own catch: both branches execute.
    const warnSpy = vi.spyOn(NO_OP_ENV.log, "warn").mockImplementation(() => {
      throw new Error("log boom");
    });
    const rebuild = vi
      .spyOn(
        Object.getPrototypeOf(manager) as { rebuildPublicView(): void },
        "rebuildPublicView",
      )
      .mockImplementation(() => {
        throw new Error("boom");
      });
    try {
      const outcome = manager.applyCommand({
        kind: "request-delete",
        input: { id },
        options: { persistMode: false },
      });
      expect(outcome.ok).toBe(true);
      expect(bump).toHaveBeenCalled();
      expect(manager.orderView()).toBeDefined();
    } finally {
      warnSpy.mockRestore();
      rebuild.mockRestore();
    }
  });
});
