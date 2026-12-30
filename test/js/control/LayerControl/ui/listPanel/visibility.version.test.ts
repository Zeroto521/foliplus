// test/js/control/LayerControl/ui/listPanel/visibility.version.test.ts - the View's role
// tables refresh at the one version writer (bumpPanelVersion) and never on a fold.
import { asInvalidInput } from "#test/fixture.js";
import { asDouble } from "#test/fixture.js";
import { initFixture } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INTENT, type OrderView, ROLE } from "#core/layer/index.js";
import { roleAggregates } from "#control/LayerControl/ui/listPanel/visibility.js";

const data = [
  { id: "a", name: "A", role: ROLE.OVERLAY },
  { id: "b", name: "B", role: ROLE.OVERLAY },
];
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = "";
});

const fixture = () => {
  const f = initFixture({ data });
  cleanup = () => f.manager.debouncedEnforce?.cancel?.();
  return f;
};

describe("role aggregate version refresh", () => {
  it("serves repeated reads from the same table", () => {
    const { ui } = fixture();
    const first = roleAggregates(ui, ROLE.OVERLAY);
    for (let i = 0; i < 20; i++) expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(first);
  });

  it("does not rebuild when only a fold opinion changes", () => {
    const { ui } = fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    ui.listPanel.foldedRoles[ROLE.OVERLAY] = true;
    ui.listPanel.foldedFolders["folder:overlay:roads"] = false;
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
  });

  it("refreshes after a user visibility write", () => {
    const { ui } = fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    ui.setVisibleIntent("a", false, false);
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.on).toBe(before.on - 1);
  });

  // The version writer is the ONLY invalidation signal: an out-of-funnel write
  // stays stale until the bump. The write side is closed by
  // aggregate-funnel-writes.test.ts; this closes the read side.
  it("serves the stale table when a value changes without a bump, then refreshes on the bump", () => {
    const { ui } = fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    const initialOn = before.on;

    ui.intentStore.setValue("a", INTENT.VISIBLE, false);

    expect(roleAggregates(ui, ROLE.OVERLAY)).toBe(before);
    ui.bumpPanelVersion();
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(before);
    expect(after.on).toBe(initialOn - 1);
  });

  // The version writer must also survive a bump before the first order apply:
  // the View does not exist yet, so there is no table to refresh, but the
  // version still advances and the next bump fills the table from scratch.
  it("advances the version without a View, then fills the table on the next bump", () => {
    const { ui } = fixture();
    const baseline = roleAggregates(ui, ROLE.OVERLAY);
    const orderView = vi
      .spyOn(ui.c, "orderView")
      .mockReturnValue(asInvalidInput<OrderView>(undefined));
    const before = ui.panelVersion;

    ui.bumpPanelVersion();

    expect(ui.panelVersion).toBe(before + 1);
    expect(orderView).toHaveBeenCalledTimes(1);
    expect(roleAggregates(ui, ROLE.OVERLAY).total).toBe(0);

    orderView.mockRestore();
    ui.bumpPanelVersion();
    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).not.toBe(baseline);
    expect(after.total).toBe(baseline.total);
  });

  it("gives a thinned stub without an order view a stable empty table", () => {
    const stub = asDouble<Parameters<typeof roleAggregates>[0]>({
      intentStore: { visibleOf: () => false },
      listPanel: { foldedRoles: {}, foldedFolders: {} },
    });
    const first = roleAggregates(stub, ROLE.OVERLAY);
    expect(first.total).toBe(0);
    expect(first.on).toBe(0);
    expect(roleAggregates(stub, ROLE.OVERLAY).total).toBe(0);
  });

  it("refreshes after an order-doc apply", () => {
    const { ui, manager } = fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    manager.reapplyCurrentDoc();
    expect(roleAggregates(manager.ui!, ROLE.OVERLAY)).not.toBe(before);
  });
});
