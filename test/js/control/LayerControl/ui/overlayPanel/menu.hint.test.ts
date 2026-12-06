// test/js/control/LayerControl/ui/overlayPanel/menu.hint.test.ts — the open
// more menu re-places only on order/membership/aggregate view hints, and stays
// put on an irrelevant hint at a fresh version.
import { findItem, initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, VIEW_CHANGE_HINT_KIND } from "#core/event/index.js";
import { ensureModes } from "#core/lifecycle/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { seedIntentMap } from "#control/LayerControl/ui/intent.js";

describe("LayerUI menu view hints", () => {
  let manager: ReturnType<typeof initFixture>["manager"];
  let ui: ReturnType<typeof initFixture>["ui"];
  let map: ReturnType<typeof initFixture>["map"];

  beforeEach(() => {
    ({ manager, ui, map } = initFixture());
    ui.listPanel.foldedRoles = {};
    seedIntentMap(ui, "visible", {});
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
    if (map && ensureModes(map).getMode("LayerControl") === "focusing") {
      ensureModes(map).setMode("LayerControl", null);
    }
  });

  const openTallMenu = () => {
    const item = findItem(ui, "overlay1");
    ui.openMoreMenu(item);
    const menu = item.querySelector<HTMLElement>(`.${CONST.CLASSES.MORE_MENU}`)!;
    return { item, menu };
  };

  const flushFrame = () =>
    new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

  // jsdom has no layout, so an explicit tall scrollHeight makes the placement
  // pass write a maxHeight cap. The cap is the observable that run() fired.
  const makeTall = (menu: HTMLElement) => {
    Object.defineProperty(menu, "scrollHeight", { value: 300, configurable: true });
  };

  for (const kind of [
    VIEW_CHANGE_HINT_KIND.MEMBERSHIP,
    VIEW_CHANGE_HINT_KIND.AGGREGATE,
  ]) {
    it(`re-places the open menu on a fresh ${kind} hint`, async () => {
      const { menu } = openTallMenu();
      await flushFrame();
      makeTall(menu);
      ui.events.publish(EVENTS.LAYER_VIEW_CHANGED, {
        version: manager.view().version + 10,
        changes: [{ kind, key: "*" }],
      });
      await flushFrame();
      expect(menu.style.maxHeight).not.toBe("");
      ui.closeMoreMenu(false);
    });
  }

  it("does not re-place on an irrelevant hint at a fresh version", async () => {
    const { menu } = openTallMenu();
    await flushFrame();
    makeTall(menu);
    menu.style.maxHeight = "";
    ui.events.publish(EVENTS.LAYER_VIEW_CHANGED, {
      version: manager.view().version + 10,
      changes: [{ kind: VIEW_CHANGE_HINT_KIND.VIEW, key: "*" }],
    });
    await flushFrame();
    expect(menu.style.maxHeight).toBe("");
    ui.closeMoreMenu(false);
  });
});
