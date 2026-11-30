// The aggregate table cache must invalidate on structural layout facts, not
// on the folderView object identity: a rename changes only the display name
// and keeps every count the table derives, so rebuilding it is pure waste.
import { orderFromRoles } from "../../controller.fixture.js";
import { initFixture, polygonLayer } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE } from "#core/layer/index.js";
import {
  layoutFingerprint,
  roleAggregates,
} from "#control/LayerControl/ui/listPanel/visibility.js";

const nextPass = () => Promise.resolve();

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
  await nextPass();
  return built;
};

describe("roleAggregates layout fingerprint", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("a folder rename updates the display name without rebuilding the table", async () => {
    const { manager, ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    expect(before.folders.get("roads")?.total).toBe(1);

    expect(manager.renameFolder("overlay", "roads", "Streets")).toEqual({ ok: true });
    expect(manager.folderView.folders).toEqual([
      { key: "roads", name: "Streets" },
      { key: "water", name: "water" },
    ]);
    // Excluded field changed on the view; the aggregate inputs did not.
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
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

  it("keeps the existing fold semantics: rebuild with unchanged numbers", async () => {
    const { ui } = await fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);

    ui.listPanel.foldedRoles[ROLE.OVERLAY] = true;
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.total).toBe(before.total);
    expect(after.on).toBe(before.on);
  });
});
describe("layout fingerprint mutation matrix", () => {
  it("excludes display names and includes only aggregate inputs", async () => {
    const { ui } = await fixture();
    const base = ui.c.folderView;
    const fingerprint = layoutFingerprint(base);

    // A rename changes only a render field: same fingerprint, no rebuild.
    expect(
      layoutFingerprint({
        ...base,
        folders: base.folders.map(folder => ({ ...folder, name: "Renamed" })),
      }),
    ).toBe(fingerprint);

    // Each of the three included inputs must move the fingerprint on its own.
    expect(
      layoutFingerprint({
        ...base,
        folders: base.folders.filter(folder => folder.key !== "roads"),
      }),
    ).not.toBe(fingerprint);
    expect(
      layoutFingerprint({
        ...base,
        order: { ...base.order, overlay: ["water", "roads"] },
      }),
    ).not.toBe(fingerprint);
    expect(
      layoutFingerprint({
        ...base,
        members: { ...base.members, rd1: { role: "overlay", folder: "water" } },
      }),
    ).not.toBe(fingerprint);

    // A thinned stub (tests often build a partial FolderView) can declare a
    // role without its order list; the fingerprint treats that as empty.
    expect(
      layoutFingerprint({
        ...base,
        order: { ...base.order, base: undefined as unknown as string[] },
      }),
    ).not.toBe(fingerprint);
  });
});
