// control/HeatmapControl/ui/clearSelection — Clear is a user decision: it
// must not be undone by the one-shot starting selection (single-layer
// auto-select or the Python-declared layer) in the same session.
import { makeConfig, makeCtrl, makeManager, stubPointLayers } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/HeatmapControl/const.js";
import {
  bindControls,
  rebuildLayerDropdown,
} from "#control/HeatmapControl/ui/index.js";

const mounted: Array<{
  m: ReturnType<typeof makeManager>;
  ctrl: ReturnType<typeof makeCtrl>;
}> = [];

function setup(config: ComponentConfig = makeConfig()) {
  const m = makeManager();
  const ctrl = makeCtrl(m, config);
  const panel = document.createElement("div");
  bindControls(ctrl, panel);
  mounted.push({ m, ctrl });
  return { m, ctrl, panel };
}

const clearBtn = (panel: HTMLElement): HTMLButtonElement =>
  panel.querySelector(`[${CONST.DATA_ATTR.BTN_CLEAR}]`) as HTMLButtonElement;

const stubOnePointLayer = (id = "only", name = "Only") => {
  stubPointLayers([{ id, name }]);
  window.map.foliplus!.LayerAPI!.extractPoints = vi.fn(() => [
    { lat: 1, lng: 2, marker: {} },
  ]) as never;
};

afterEach(() => {
  for (const { ctrl } of mounted) ctrl.timers.dispose();
  mounted.length = 0;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  delete globalThis.h3;
  delete globalThis.chroma;
  delete globalThis.ss;
});

describe("HeatmapControl Clear keeps the selection cleared", () => {
  it("does not re-select the only point layer", () => {
    const { m, ctrl, panel } = setup();
    stubOnePointLayer();
    m.state.hasScanned = true;
    m.selectedLayerId = "only";
    rebuildLayerDropdown(ctrl);
    expect(m.selectedLayerId).toBe("only");

    clearBtn(panel).click();

    expect(m.selectedLayerId).toBeNull();
    expect(ctrl.layerSelect.value).toBe("");
  });

  it("does not resurrect the declared starting layer", () => {
    const { m, ctrl, panel } = setup(makeConfig({ layer: "Only" } as never));
    stubOnePointLayer();
    m.state.hasScanned = true;
    m.selectedLayerId = "only";
    rebuildLayerDropdown(ctrl);

    clearBtn(panel).click();

    expect(m.selectedLayerId).toBeNull();
    expect(ctrl.layerSelect.value).toBe("");
  });

  it("stays cleared on a second Clear", () => {
    const { m, ctrl, panel } = setup();
    stubOnePointLayer();
    m.state.hasScanned = true;
    m.selectedLayerId = "only";
    rebuildLayerDropdown(ctrl);

    clearBtn(panel).click();
    clearBtn(panel).click();

    expect(m.selectedLayerId).toBeNull();
    expect(ctrl.layerSelect.value).toBe("");
  });
});
