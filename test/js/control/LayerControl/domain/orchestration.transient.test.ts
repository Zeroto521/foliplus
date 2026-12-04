// test/js/control/LayerControl/domain/orchestration.transient — the ordering
// pass prices the transient tail under Leaflet's native panes, and the panel
// ladder never grows a transient row.
import { createLayerControllerFixture } from "../controller.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { NATIVE_PANE_Z_OFFSET, entryTopZ, zFor } from "#core/layer/index.js";

/** Stable native panes: the shared fixture's getPane returns a fresh element
 *  per call, which would swallow the z the pass writes. */
const stablePanes = (map: any): Record<string, HTMLElement> => {
  const panes: Record<string, HTMLElement> = {};
  map.getPane = vi.fn(
    (name: string) => (panes[name] ??= document.createElement("div")),
  );
  return panes;
};

describe("enforceOrder with a transient entry", () => {
  it("keeps the native panes above the transient tail", () => {
    const { manager, map } = createLayerControllerFixture();
    const panes = stablePanes(map);
    const ordinaryCount = manager.layerRegistry.layers.length;
    manager.layerRegistry.insertTransient(
      manager.layerRegistry.createLayerInfo({ id: "preview", transient: true }),
    );

    manager.enforceOrder();

    const topZ = entryTopZ(ordinaryCount, 1);
    expect(panes.markerPane.style.zIndex).toBe(
      String(topZ + NATIVE_PANE_Z_OFFSET.marker),
    );
    expect(panes.tooltipPane.style.zIndex).toBe(
      String(topZ + NATIVE_PANE_Z_OFFSET.tooltip),
    );
    expect(panes.popupPane.style.zIndex).toBe(
      String(topZ + NATIVE_PANE_Z_OFFSET.popup),
    );
  });

  it("leaves the transient entry out of the ordinary ladder", () => {
    const { manager, map } = createLayerControllerFixture();
    const panes = stablePanes(map);
    const ordinaryCount = manager.layerRegistry.layers.length;
    manager.enforceOrder();
    // Baseline with no transient: the native base is the ordinary top.
    expect(panes.popupPane.style.zIndex).toBe(
      String(zFor({ index: -1, count: ordinaryCount }) + NATIVE_PANE_Z_OFFSET.popup),
    );

    manager.layerRegistry.insertTransient(
      manager.layerRegistry.createLayerInfo({ id: "preview", transient: true }),
    );

    // The ladder itself did not grow a row; only the tail above it did.
    expect(manager.layerRegistry.layers).toHaveLength(ordinaryCount);
    manager.enforceOrder();
    expect(panes.popupPane.style.zIndex).toBe(
      String(entryTopZ(ordinaryCount, 1) + NATIVE_PANE_Z_OFFSET.popup),
    );
  });

  it("registers a transient entry without a ladder slot or a hidden intent", () => {
    const { manager } = createLayerControllerFixture();
    const before = manager.layerRegistry.layers.length;

    const result = manager.domain.registerEntry(
      { id: "preview", transient: true },
      false,
    );

    expect(result.layerInfo.transient).toBe(true);
    expect(result.mutation.kind).toBe("insert");
    // The ordinal is the position — a transient never claims a ladder index.
    expect(result.mutation.index).toBe(0);
    // No panel intent read: a transient is never hidden by the visibility row.
    expect(result.hidden).toBe(false);
    expect(manager.layerRegistry.layers).toHaveLength(before);
    expect(manager.layerRegistry.transientItems.map(info => info.id)).toEqual([
      "preview",
    ]);

    // Re-registration keeps the ledger and the ordinal.
    manager.domain.registerEntry({ id: "preview", transient: true }, false);
    expect(manager.layerRegistry.transientItems.map(info => info.id)).toEqual([
      "preview",
    ]);

    // Generic teardown retires it without touching the ladder.
    const retired = manager.domain.unregisterEntry("preview");
    expect(retired.layerInfo?.id).toBe("preview");
    expect(manager.layerRegistry.transientSize).toBe(0);
    expect(manager.layerRegistry.layers).toHaveLength(before);
  });

  it("prices several transients newest-highest without throwing", () => {
    const { manager, map } = createLayerControllerFixture();
    const panes = stablePanes(map);
    const ordinaryCount = manager.layerRegistry.layers.length;
    const registry = manager.layerRegistry;
    registry.insertTransient(
      registry.createLayerInfo({ id: "older", transient: true }),
    );
    registry.insertTransient(
      registry.createLayerInfo({ id: "newer", transient: true }),
    );

    expect(() => manager.enforceOrder()).not.toThrow();
    expect(panes.popupPane.style.zIndex).toBe(
      String(entryTopZ(ordinaryCount, 2) + NATIVE_PANE_Z_OFFSET.popup),
    );
    expect(registry.transientItems.map(info => info.id)).toEqual(["newer", "older"]);
  });
});
