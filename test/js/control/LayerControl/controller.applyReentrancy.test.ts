// test/js/control/LayerControl/controller.applyReentrancy - an apply fired from
// inside an apply's own effects is queued, never nested.
import { initFixture, polygonLayer } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type CommandOutcome,
  FILTER_SOURCE,
  type LayerFilter,
} from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

/** Max nesting of running apply bodies. A queued dispatch never enters one,
 *  so a correct queue keeps this at 1 whatever the caller stack looks like. */
const instrument = (manager: LayerController): (() => number) => {
  const target = manager as any;
  const original = target.runApply.bind(manager);
  let depth = 0;
  let max = 0;
  target.runApply = (...args: unknown[]) => {
    depth += 1;
    max = Math.max(max, depth);
    try {
      return original(...args);
    } finally {
      depth -= 1;
    }
  };
  return () => max;
};

/** The event bus has on/off only: guard the handler so it runs once. */
const once = (fn: () => void): (() => void) => {
  let fired = false;
  return () => {
    if (fired) return;
    fired = true;
    fn();
  };
};

const register = (manager: LayerController, id: string) =>
  manager.registerLayer({
    id,
    name: id,
    layer: polygonLayer(),
  } as any);

describe("apply reentrancy", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });

  it("queues a dispatch from an event handler instead of nesting (R1)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    const maxDepth = instrument(manager);
    const unregister = vi.spyOn(manager, "unregisterLayer");
    let nested: CommandOutcome | undefined;
    manager.events.on(
      EVENTS.LAYER_VIEW_CHANGED,
      once(() => {
        manager.unregisterLayer("probe");
        nested = manager.applyCommand({
          type: COMMAND_TYPES.ABSENT,
          opts: { persist: false, force: true },
        });
      }),
    );

    register(manager, "probe3");

    expect(maxDepth()).toBe(1);
    expect(nested).toMatchObject({ ok: false, reason: "reentrant" });
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(manager.layerRegistry.get("probe")).toBeUndefined();
  });

  it("queues a filter write from an event handler (R2)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    const store = manager.filterStore;
    store.registerHost("probe", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      apply: () => {},
      publish: () => {},
    });
    const maxDepth = instrument(manager);
    const setFilter = vi.spyOn(store, "setFilter");
    const filter = { op: "and", children: [] } as unknown as LayerFilter;
    manager.events.on(
      EVENTS.LAYER_VIEW_CHANGED,
      once(() => {
        store.setFilter("probe", FILTER_SOURCE.GENERIC, filter);
      }),
    );

    register(manager, "probe3");

    expect(maxDepth()).toBe(1);
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(store.getFilter("probe", FILTER_SOURCE.GENERIC)).toEqual(filter);
  });

  it("runs a queued command exactly once when the handler throws (R3)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    const unregister = vi.spyOn(manager, "unregisterLayer");
    manager.events.on(
      EVENTS.LAYER_VIEW_CHANGED,
      once(() => {
        manager.unregisterLayer("probe");
        throw new Error("probe-boom");
      }),
    );

    // The settled operation records a handler failure instead of rethrowing,
    // so the invariant under test is the drain: the queued command runs once.
    register(manager, "probe3");
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(manager.layerRegistry.get("probe")).toBeUndefined();
  });
});
