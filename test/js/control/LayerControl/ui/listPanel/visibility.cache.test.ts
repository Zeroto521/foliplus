// The role table cache: one table per visibility-input version, shared by every consumer.
//
// `roleAggregates` is read by the role header, every folder row, the
// toggle-all sync and the checkbox handler, several times per render. The
// cache holds one table until a versioned funnel (applyOrder / setVisibleIntent /
// setAuthorVisible) bumps the panel version; folds and paint intents do not.
import { initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INTENT, ROLE } from "#core/layer/index.js";
import { applyVisibility } from "#control/LayerControl/ui/listPanel/index.js";
import { roleAggregates } from "#control/LayerControl/ui/listPanel/visibility.js";

const overlayData = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `ov${i}`,
    name: `Overlay ${i}`,
    role: "overlay" as const,
    layer: { options: {} },
  }));

describe("roleAggregates cache", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("builds one table for every consumer of one version", () => {
    const { ui } = initFixture({ data: overlayData(4) });
    const first = roleAggregates(ui, ROLE.OVERLAY);

    const second = roleAggregates(ui, ROLE.OVERLAY);
    const base = roleAggregates(ui, ROLE.BASE);

    expect(first.total).toBe(4);
    expect(second).toBe(first);
    expect(base.total).toBe(1);
  });

  it("rebuilds when a layer is registered or unregistered", () => {
    const { ui } = initFixture({ data: overlayData(2) });
    expect(roleAggregates(ui, ROLE.OVERLAY).total).toBe(2);

    ui.c.registerLayer({
      id: "late",
      name: "Late",
      role: "overlay",
      layer: { options: {} },
    });
    expect(roleAggregates(ui, ROLE.OVERLAY).total).toBe(3);

    ui.c.unregisterLayer("late");
    expect(roleAggregates(ui, ROLE.OVERLAY).total).toBe(2);
  });

  it("rebuilds when a visibility intent changes", () => {
    const { ui } = initFixture({ data: overlayData(2) });
    const before = roleAggregates(ui, ROLE.OVERLAY);
    expect(before.on).toBe(2);

    applyVisibility(ui, "ov0", false);

    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.total).toBe(2);
    expect(after.on).toBe(1);
  });

  it("keeps the table when only a fold opinion changes", () => {
    const { ui } = initFixture({ data: overlayData(2) });
    const before = roleAggregates(ui, ROLE.OVERLAY);

    ui.listPanel.foldedRoles[ROLE.OVERLAY] = true;

    // Folding repaints the group rows but cannot move a count, so the table
    // is reused — this is the rebuild the version counter removes.
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
  });

  it("keeps the table when only a style intent changes", () => {
    const { ui } = initFixture({ data: overlayData(2) });
    const before = roleAggregates(ui, ROLE.OVERLAY);

    ui.intentStore.setValue("ov0", INTENT.OPACITY, 0.5);

    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
  });

  it("counts a layer whose author declared it hidden only when it is on", () => {
    const { ui } = initFixture({
      data: [
        {
          id: "shown",
          name: "Shown",
          role: "overlay" as const,
          layer: { options: {} },
        },
        {
          id: "hidden",
          name: "Hidden",
          role: "overlay" as const,
          layer: { options: {} },
          is_shown: false,
        },
      ],
    });

    const table = roleAggregates(ui, ROLE.OVERLAY);
    expect(table.total).toBe(2);
    expect(table.on).toBe(1);
  });
});
