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
    // A single keyed commit per registration must stay linear in the layer
    // count; the old full rebuild was quadratic in structural writes.
    expect(probe.counts.structural).toBeLessThanOrEqual(30 * 50);
    expect(probe.counts.setAttribute).toBeLessThanOrEqual(220 * 50);
    expect(probe.counts.innerHTML).toBeLessThanOrEqual(30 * 50);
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
    // The full rebuild clears the live container once and appends one built
    // fragment: two structural writes. It no longer parses HTML (the clear is
    // replaceChildren), so innerHTML stays 0 - the probe counts replaceChildren
    // as structural, or a future live clear would be invisible.
    expect(rebuildProbe.counts.structural).toBe(2);
    expect(rebuildProbe.counts.innerHTML).toBe(0);
    expect(rebuildProbe.counts.textContent).toBe(0);

    const reorder = initFixture({ data });
    const reorderProbe = countPanelWrites(attachedPanel(reorder.ui));
    try {
      reorder.manager.moveLayerUp("q25");
    } finally {
      reorderProbe.restore();
    }
    // A reorder moves nodes only: one structural write, no rebuild, no text
    // churn. Attribute paints stay bounded by the touched row set.
    expect(reorderProbe.counts.structural).toBe(1);
    expect(reorderProbe.counts.innerHTML).toBe(0);
    expect(reorderProbe.counts.textContent).toBe(0);
    expect(reorderProbe.counts.setAttribute).toBeLessThanOrEqual(60);
  }, 30_000);
});
