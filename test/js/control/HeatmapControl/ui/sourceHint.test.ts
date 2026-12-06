// control/HeatmapControl/ui/sourceHint — the empty-state hint must name the
// real cause (no point layer vs every point layer hidden) and must not outlive
// the state it describes: a source that appears later clears it.
import { makeCtrl, makeManager, stubPointLayers } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HINT_DURATION } from "#core/overlay/index.js";
import { initScan, rebuildLayerDropdown } from "#control/HeatmapControl/ui/index.js";

const mounted: Array<{ ctrl: ReturnType<typeof makeCtrl> }> = [];

const mountHint = () => {
  const hint = { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() };
  (window.map.foliplus as unknown as { hint: unknown }).hint = hint;
  return hint;
};

const settle = async (ctrl: ReturnType<typeof makeCtrl>) => {
  vi.useFakeTimers();
  initScan(ctrl);
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
};

afterEach(() => {
  for (const { ctrl } of mounted) ctrl.timers.dispose();
  mounted.length = 0;
  vi.restoreAllMocks();
  delete globalThis.h3;
  delete globalThis.chroma;
  delete globalThis.ss;
});

describe("HeatmapControl empty-source hint", () => {
  it("names hidden point layers instead of claiming none exist", async () => {
    const m = makeManager();
    window.map.foliplus!.LayerAPI!.isLayerControl = true;
    stubPointLayers([{ id: "hidden", name: "Hidden", visible: false }]);
    window.map.foliplus!.LayerAPI!.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]) as never;
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });

    await settle(ctrl);

    expect(hint.set).toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("hidden"),
      { duration: HINT_DURATION.LONG },
    );
    expect(hint.set).not.toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("No point layers found"),
      expect.anything(),
    );
  });

  it("probes hidden layers through forEachPoint when the API offers it", async () => {
    const m = makeManager();
    window.map.foliplus!.LayerAPI!.isLayerControl = true;
    stubPointLayers([{ id: "hidden", name: "Hidden", visible: false }]);
    window.map.foliplus!.LayerAPI!.forEachPoint = vi.fn((_id: string, fn: () => void) =>
      fn(),
    ) as never;
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });

    await settle(ctrl);

    expect(hint.set).toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("hidden"),
      { duration: HINT_DURATION.LONG },
    );
  });

  it("keeps the no-layer hint when the map really has no point layer", async () => {
    const m = makeManager();
    window.map.foliplus!.LayerAPI!.isLayerControl = true;
    stubPointLayers([]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });

    await settle(ctrl);

    expect(hint.set).toHaveBeenCalledWith(
      "HeatmapControl",
      "",
      expect.stringContaining("No point layers found"),
      { duration: HINT_DURATION.LONG },
    );
  });

  it("clears the stale hint when a source appears after the settle pass", async () => {
    const m = makeManager();
    window.map.foliplus!.LayerAPI!.isLayerControl = true;
    stubPointLayers([]);
    const hint = mountHint();
    const ctrl = makeCtrl(m);
    mounted.push({ ctrl });
    await settle(ctrl);
    expect(hint.set).toHaveBeenCalledTimes(1);

    stubPointLayers([{ id: "late", name: "Late" }]);
    window.map.foliplus!.LayerAPI!.extractPoints = vi.fn(() => [
      { lat: 1, lng: 2, marker: {} },
    ]) as never;
    rebuildLayerDropdown(ctrl);

    expect(hint.clear).toHaveBeenCalledWith("HeatmapControl");
  });
});
