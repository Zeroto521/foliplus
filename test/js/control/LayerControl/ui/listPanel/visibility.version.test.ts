// test/js/control/LayerControl/ui/listPanel/visibility.version — the role aggregate cache rebuilds once per visibility-input version, never on a fold.
import { initFixture } from "../fixture.js";
import { afterEach, expect, it, vi } from "vitest";
import { INTENT, ROLE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { roleAggregates } from "#control/LayerControl/ui/listPanel/visibility.js";
import { MENU_ACTIONS } from "#control/LayerControl/ui/overlayPanel/menu.js";
import { openSurface } from "#control/LayerControl/ui/overlayPanel/openSurface.js";

const state = vi.hoisted(() => ({ builds: 0 }));
vi.mock("#core/layer/index.js", async importOriginal => {
  const actual = await importOriginal<typeof import("#core/layer/index.js")>();
  return {
    ...actual,
    buildRoleAggregates: (...args: Parameters<typeof actual.buildRoleAggregates>) => {
      state.builds += 1;
      return actual.buildRoleAggregates(...args);
    },
  };
});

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
  roleAggregates(f.ui, ROLE.OVERLAY); // prime the table at the current version
  state.builds = 0;
  return f;
};

describe("role aggregate version cache", () => {
  it("serves repeated reads from one build", () => {
    const { ui } = fixture();
    for (let i = 0; i < 20; i++) roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(0);
  });

  it("does not rebuild when only a fold opinion changes", () => {
    const { ui } = fixture();
    ui.listPanel.foldedRoles[ROLE.OVERLAY] = true;
    ui.listPanel.foldedFolders["folder:overlay:roads"] = false;
    roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(0);
  });

  it("rebuilds exactly once after a user visibility write", () => {
    const { ui } = fixture();
    ui.setVisibleIntent("a", false, false);
    roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
    for (let i = 0; i < 10; i++) roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
  });

  // P2-3: without the epoch fallback a write that escapes its funnel would
  // stay stale forever. The guard closes the write side; this test closes the
  // read side by proving a bump is the ONLY cache invalidation signal.
  it("serves a stale table when a visibility value changes without a bump", () => {
    const { ui } = fixture();
    const before = roleAggregates(ui, ROLE.OVERLAY);
    const initialOn = before.on;
    expect(initialOn).toBeGreaterThan(0);

    // Deliberate out-of-funnel write: the harness guard flags this pattern in
    // production sources (see aggregate-funnel-writes.test.ts); here it shows
    // the cache consequence if that discipline is ever broken.
    ui.intentStore.setValue("a", INTENT.VISIBLE, false);

    const after = roleAggregates(ui, ROLE.OVERLAY);
    expect(after).toBe(before);
    expect(after.on).toBe(initialOn);
    ui.bumpPanelVersion();
    expect(roleAggregates(ui, ROLE.OVERLAY).on).toBe(initialOn - 1);
    expect(state.builds).toBe(1);
  });

  it("builds zero tables through all three real fold handlers", async () => {
    // A fold repaint skips both version funnels: seedAuthorVisible (which calls
    // setAuthorVisible) and replayStoredStateAll (which dispatches an order command). Spy on
    // the funnels themselves so a replay sneaking back in is RED, not a guessed
    // count from a rebuilt table.
    const { ui, manager } = fixture();
    const seed = vi.spyOn(ui, "setAuthorVisible");
    const replay = vi.spyOn(ui.c, "replayStoredStateAll");
    const applyCommand = vi.spyOn(
      manager as unknown as { applyCommand(): void },
      "applyCommand",
    );
    const { toggleFold, toggleFolderFold } =
      await import("#control/LayerControl/ui/listPanel/drag.js");
    toggleFold(ui, ROLE.OVERLAY);
    toggleFolderFold(ui, ROLE.OVERLAY, "roads");
    openSurface(ui, {
      kind: "menu",
      item: document.createElement("button"),
      menu: document.createElement("ul"),
      layerId: "",
      role: ROLE.OVERLAY,
    });
    MENU_ACTIONS[CONST.ACTION.COLLAPSE_ALL](ui, {} as never);
    expect(seed).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
    expect(applyCommand).not.toHaveBeenCalled();
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBeTruthy();
    expect(state.builds).toBe(0);
  });

  it("rebuilds exactly once when the version is bumped directly", () => {
    const { ui } = fixture();
    ui.bumpPanelVersion();
    roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
    for (let i = 0; i < 5; i++) roleAggregates(ui, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
  });

  it("serves an empty table from a thinned stub without panelVersion", () => {
    // The ?? 0 fallback is a real path: thinned stubs used by dimension tests
    // have no panelVersion and no order view. They must get a stable empty
    // table, not a throw and not a builder call.
    state.builds = 0;
    const stub = {
      intentStore: { visibleOf: () => false },
      listPanel: { foldedRoles: {}, foldedFolders: {} },
    } as unknown as Parameters<typeof roleAggregates>[0];
    const first = roleAggregates(stub, ROLE.OVERLAY);
    expect(first.total).toBe(0);
    expect(first.on).toBe(0);
    expect(roleAggregates(stub, ROLE.OVERLAY).total).toBe(0);
    expect(state.builds).toBe(0);
  });

  it("rebuilds exactly once after an order-doc apply", () => {
    const { manager } = fixture();
    // loadSavedOrder is one forced applyCommand call (a reorder calls applyCommand
    // twice — once for the local commit, once to persist the re-ranked doc).
    manager.loadSavedOrder();
    roleAggregates(manager.ui!, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
    roleAggregates(manager.ui!, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
  });
});
