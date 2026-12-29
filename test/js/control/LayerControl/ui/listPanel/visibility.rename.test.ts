// The aggregate table cache is keyed by the panel version, not by the folderView
// object identity. A rename applies a new order doc through applyOrder, so it bumps
// the version and rebuilds the table once even though the counts do not change:
// the version funnel is deliberately coarse (one version for all order writes)
// rather than a second fingerprint that would have to exclude display names.
import { orderFromRoles } from "#test/control/LayerControl/controller.fixture.js";
import { initFixture, polygonLayer } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE } from "#core/layer/index.js";
import { roleAggregates } from "#control/LayerControl/ui/listPanel/visibility.js";

const fixture = async () => {
  const built = initFixture({
    seedOrderTree: orderFromRoles({ overlay: ["roads", "water"] }),
    data: [
      {
        id: "rd1",
        name: "Roads",
        role: "overlay",
        folder: "Roads",
        layer: polygonLayer(),
      },
      {
        id: "wt1",
        name: "Water",
        role: "overlay",
        folder: "Water",
        layer: polygonLayer(),
      },
    ],
  });
  return built;
};

describe("roleAggregates version cache", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("a folder rename rebuilds once but keeps the counts", async () => {
    const { manager, ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    expect(before.folders.get("roads")?.total).toBe(1);

    expect(manager.renameFolder("overlay", "roads", "Streets")).toEqual({ ok: true });
    expect(manager.folderView.folders).toEqual([
      { key: "roads", name: "Streets" },
      { key: "water", name: "water" },
    ]);
    // A rename applies a new order doc, so the version bumps even though the
    // aggregate inputs did not change: rebuild once, same numbers.
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.folders.get("roads")?.total).toBe(1);
  });

  it("a membership move rebuilds and recounts the affected folders", async () => {
    const { manager, ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);

    expect(manager.moveLayerToFolder("wt1", "roads")).toBe(true);
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.folders.get("roads")?.total).toBe(2);
    expect(after.folders.get("water")?.total ?? 0).toBe(0);
  });

  it("a branch reorder rebuilds even though the counts stay equal", async () => {
    const { manager, ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);

    expect(manager.reorderFolder("overlay", "roads", "water", true)).toBe(true);
    expect(manager.folderView.order.overlay ?? []).toEqual(["water", "roads"]);
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.folders.get("roads")?.total).toBe(1);
    expect(after.folders.get("water")?.total).toBe(1);
  });

  it("a role migration rebuilds both role tables", async () => {
    const { manager, ui } = await fixture();
    const overlayBefore = roleAggregates(ui, ROLE.OVERLAY);
    const baseBefore = roleAggregates(ui, ROLE.BASE);

    manager.unregisterLayer("wt1");
    manager.registerLayer({
      id: "wt1",
      name: "Water",
      role: "base",
      layer: polygonLayer(),
    });
    const overlayAfter = roleAggregates(ui, ROLE.OVERLAY);
    expect(overlayAfter).not.toBe(overlayBefore);
    expect(overlayAfter.folders.get("water")?.total ?? 0).toBe(0);
    expect(roleAggregates(ui, ROLE.BASE)).not.toBe(baseBefore);
  });

  it("a fold opinion change does not rebuild the table", async () => {
    const { ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);

    ui.listPanel.foldedRoles[ROLE.OVERLAY] = true;
    // Counts do not depend on fold, so the table is reused.
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
  });
});
