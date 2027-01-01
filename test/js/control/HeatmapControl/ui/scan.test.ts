// control/HeatmapControl/ui/scan — the empty-state hint must not outlive the
// state it describes (a source that appears later clears it), and layer
// visibility must not make a point layer look absent.
import { makeCtrl, makeManager, stubFeatures, stubPointLayers } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  layerControlOf,
  registerLayerControl,
  unregisterLayerControl,
} from "#core/layer/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { initScan, rebuildLayerDropdown } from "#control/HeatmapControl/ui/index.js";

const mounted: Array<{ ctrl: ReturnType<typeof makeCtrl> }> = [];

const mountHint = () => {
  const hint = { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() };
  window.map.foliplus.hint = hint;
  return hint;
};

/** The manager carries its own map object; makeCtrl mirrors the window.map
 *  foliplus stub onto it, so the owner must be registered on that map. */
const mountOwner = (map: L.Map) => {
  // This fixture writes a bare LayerApi stub; mirror the owner table's verdict.
  Object.defineProperty(map.foliplus!.layerApi!, "isLayerControlMounted", {
    value: true,
    configurable: true,
  });
  registerLayerControl(map, map.foliplus!.layerApi!);
};

const settle = async (ctrl: ReturnType<typeof makeCtrl>) => {
  vi.useFakeTimers();
  initScan(ctrl);
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
};

afterEach(() => {
  for (const { ctrl } of mounted) {
    const owner = layerControlOf(ctrl.manager.map);
    if (owner) unregisterLayerControl(ctrl.manager.map, owner);
    ctrl.timers.dispose();
  }
  mounted.length = 0;
  vi.restoreAllMocks();
  delete globalThis.h3;
  delete globalThis.chroma;
  delete globalThis.ss;
});

describe("HeatmapControl empty-source hint", () => {
  it("lists a hidden point layer and shows no empty-source hint", async () => {
    // LayerControl visibility only controls the map draw: the heatmap keeps
    // its own source list, so a hidden layer is selectable and not "missing".
    const m = makeManager();
    Object.defineProperty(window.map.foliplus!.layerApi!, "layers", {
      get: () => [],
      configurable: true,
    });
    stubPointLayers([{ id: "hidden", name: "Hidden", visible: false }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });
    mountOwner(ctrl.manager.map);

    await settle(ctrl);

    expect(m.pointLayers.map(info => info.id)).toEqual(["hidden"]);
    expect(hint.set).not.toHaveBeenCalled();
    expect(hint.clear).toHaveBeenCalledWith("HeatmapControl");
  });

  it("keeps the no-layer hint when the map really has no point layer", async () => {
    const m = makeManager();
    Object.defineProperty(window.map.foliplus!.layerApi!, "layers", {
      get: () => [],
      configurable: true,
    });
    stubPointLayers([]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });
    mountOwner(ctrl.manager.map);

    await settle(ctrl);

    expect(hint.set).toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("No point layers found"),
      { duration: HINT_DURATION.LONG },
    );
  });

  it("reads isLayerControlMounted from the handle even when an owner is registered", async () => {
    // The death RED for the documented slot: a regression back to the owner
    // table would see hasLayerControl=true here and show no_layer instead.
    const m = makeManager();
    stubPointLayers([]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });
    mountOwner(ctrl.manager.map);
    Object.defineProperty(
      ctrl.manager.map.foliplus!.layerApi!,
      "isLayerControlMounted",
      {
        value: false,
        configurable: true,
      },
    );

    await settle(ctrl);

    expect(hint.set).toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("requires LayerControl"),
      { duration: HINT_DURATION.LONG },
    );
  });

  it("clears the stale hint when a source appears after the settle pass", async () => {
    const m = makeManager();
    Object.defineProperty(window.map.foliplus!.layerApi!, "layers", {
      get: () => [],
      configurable: true,
    });
    stubPointLayers([]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });
    mountOwner(ctrl.manager.map);
    await settle(ctrl);
    expect(hint.set).toHaveBeenCalledTimes(1);

    stubPointLayers([{ id: "late", name: "Late" }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    rebuildLayerDropdown(ctrl);

    expect(hint.clear).toHaveBeenCalledWith("HeatmapControl");
  });
});
