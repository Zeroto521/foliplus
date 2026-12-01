// test/js/control/LayerControl/ui/listPanel/visibility.version — the role aggregate cache rebuilds once per visibility-input version, never on a fold.
import { initFixture } from "../fixture.js";
import { afterEach, expect, it, vi } from "vitest";
import { INTENT, ROLE } from "#core/layer/index.js";
import { roleAggregates } from "#control/LayerControl/ui/listPanel/visibility.js";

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
    ui.listPanel.foldedFolders["overlay::roads"] = false;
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

  it("builds zero tables through the real fold handlers", async () => {
    // Copilot P2: the fold handlers repaint through rebuildList, whose
    // init pass used to re-seed the author default (a version write) and
    // replay the saved order (applyDoc, another bump). Both are skipped on
    // a fold repaint, so folding never invalidates the table it reads.
    const { ui } = fixture();
    const { toggleFold, toggleFolderFold } =
      await import("#control/LayerControl/ui/listPanel/drag.js");
    toggleFold(ui, ROLE.OVERLAY);
    toggleFolderFold(ui, ROLE.OVERLAY, "roads");
    expect(roleAggregates(ui, ROLE.OVERLAY)).toBeTruthy();
    expect(state.builds).toBe(0);
  });

  it("rebuilds exactly once after an order-doc apply", () => {
    const { manager } = fixture();
    // loadSavedOrder is one forced applyDoc call (a reorder calls applyDoc
    // twice — once for the local commit, once to persist the re-ranked doc).
    manager.loadSavedOrder();
    roleAggregates(manager.ui!, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
    roleAggregates(manager.ui!, ROLE.OVERLAY);
    expect(state.builds).toBe(1);
  });
});
