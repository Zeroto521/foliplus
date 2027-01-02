// test/js/control/LayerControl/controller.retire.test.ts — the retirement guard
// is observed through the public registration contract: an entry is retired by
// identity (never by a permanent id ban), a registration whose entry retires
// mid-notify returns null and announces no membership, and a destroyed control
// retires everything it held.
import { initFixture, polygonLayer, trackMembership } from "./ui/fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUi } from "#control/LayerControl/ui/index.js";
import { setIntent } from "#control/LayerControl/ui/intent.js";

describe("LayerController retirement guards", () => {
  let manager: LayerController;
  let ui: LayerUi;

  beforeEach(() => {
    ({ manager, ui } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
  });

  it("re-registering a retired id creates a new live entry", () => {
    // The id is live again after unregister: the guard is entry identity, not
    // a permanent id ban, so the new registration must hand back a live row
    // and announce its own membership.
    const first = manager.layerRegistry.get("overlay1");
    expect(first).toBeDefined();
    const memberships: string[] = [];
    manager.events.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, payload => {
      if (payload.id === "overlay1") memberships.push(payload.id);
    });

    manager.unregisterLayer("overlay1");
    expect(manager.layerRegistry.has("overlay1")).toBe(false);
    const row = manager.registerLayer({
      id: "overlay1",
      name: "Points again",
      role: "overlay",
    });

    expect(row).not.toBeNull();
    const second = manager.layerRegistry.get("overlay1");
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(memberships).toEqual(["overlay1", "overlay1"]);
  });

  it("a registration retired by a subscriber mid-notify returns null and announces no membership", () => {
    // The projection notify is the registration's own side-effect window: a
    // subscriber that unregisters the entry there ends the registration. The
    // outer call must not hand back a row or announce a membership for the
    // retired entry — only the unregister's own announcement goes out.
    setIntent(ui, "second", "isVisible", false);
    ui.intentStore.seedProvenance("second", ["isVisible"]);
    const memberships: string[] = [];
    let deliveries = 0;
    manager.events.on(EVENTS.LAYER_SHOWN_CHANGED, payload => {
      if (payload.id !== "second") return;
      deliveries += 1;
      if (deliveries === 1) manager.unregisterLayer("second");
    });
    manager.events.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, payload => {
      if (payload.id === "second") memberships.push(payload.id);
    });

    expect(
      manager.registerLayer({
        id: "second",
        name: "Second",
        role: "overlay",
        layer: polygonLayer(),
      }),
    ).toBeNull();

    expect(manager.layerRegistry.has("second")).toBe(false);
    expect(memberships).toEqual(["second"]);
  });

  it("a registration replaced under the same id mid-notify returns null and keeps the replacement", () => {
    const first = polygonLayer();
    const replacement = polygonLayer();
    const onMap = trackMembership(ui.c.map);
    onMap.set(first, true);
    const memberships: string[] = [];
    manager.events.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, payload => {
      if (payload.id !== "second") return;
      memberships.push(payload.id);
      if (memberships.length === 1) {
        manager.registerLayer({
          id: "second",
          name: "Second",
          role: "overlay",
          layer: replacement,
        });
      }
    });

    expect(
      manager.registerLayer({
        id: "second",
        name: "Second",
        role: "overlay",
        layer: first,
      }),
    ).toBeNull();

    expect(memberships).toEqual(["second", "second"]);
    expect(manager.layerRegistry.get("second")?.layer).toBe(replacement);
    expect(onMap.get(replacement)).toBe(true);
  });

  it("destroying the control retires every entry it held", () => {
    expect(manager.layerRegistry.get("overlay1")).toBeDefined();

    manager.destroy();

    expect(manager.layerRegistry.get("overlay1")).toBeUndefined();
    // A dead control cannot register a live row again: the registration
    // retires with the control and hands back null.
    expect(
      manager.registerLayer({ id: "overlay1", name: "Again", role: "overlay" }),
    ).toBeNull();
  });
});
