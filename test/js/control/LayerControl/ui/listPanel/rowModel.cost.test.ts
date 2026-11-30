// test/js/control/LayerControl/ui/listPanel/rowModel.cost — baseline write counts before the single-commit migration.
import { attachedPanel, initFixture } from "../fixture.js";
import { countPanelWrites } from "./rowModel.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROLE } from "#core/layer/index.js";
import { renderInitialList } from "#control/LayerControl/ui/listPanel/index.js";

describe("panel write baseline (P1 snapshot)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("pins the 50-layer batch registration cost", () => {
    const { manager, ui } = initFixture({ data: [] });
    const probe = countPanelWrites(attachedPanel(ui));
    try {
      for (let i = 0; i < 50; i++) {
        manager.registerLayer({ id: `p${i}`, name: `P${i}`, role: ROLE.OVERLAY });
      }
    } finally {
      probe.restore();
    }
    // Measured on merged main@5e6790e35 (after the rail-adapter merge). P2 must move structural far below
    // this O(N) baseline via one keyed commit per frame.
    expect(probe.counts).toEqual({
      structural: 1425,
      setAttribute: 10584,
      textContent: 1525,
      innerHTML: 1375,
    });
  }, 30_000);

  it("pins the full rebuild and single reorder baselines", () => {
    const data = Array.from({ length: 50 }, (_, i) => ({
      id: `q${i}`,
      name: `Q${i}`,
      role: ROLE.OVERLAY,
    }));
    const rebuild = initFixture({ data });
    const rebuildProbe = countPanelWrites(attachedPanel(rebuild.ui));
    try {
      renderInitialList(rebuild.ui);
    } finally {
      rebuildProbe.restore();
    }
    expect(rebuildProbe.counts).toEqual({
      structural: 2,
      setAttribute: 636,
      textContent: 0,
      innerHTML: 1,
    });

    const reorder = initFixture({ data });
    const reorderProbe = countPanelWrites(attachedPanel(reorder.ui));
    try {
      reorder.manager.moveLayerUp("q25");
    } finally {
      reorderProbe.restore();
    }
    expect(reorderProbe.counts).toEqual({
      structural: 1,
      setAttribute: 53,
      textContent: 0,
      innerHTML: 0,
    });
  }, 30_000);
});
