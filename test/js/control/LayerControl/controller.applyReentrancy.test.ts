// test/js/control/LayerControl/controller.applyReentrancy - an apply fired from
// inside an apply's own effects is queued, never nested.
import { TEST_ENV, initFixture, polygonLayer } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type CommandOutcome,
  FILTER_SOURCE,
  type LayerFilter,
} from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

/** The event bus has on/off only: guard the handler so it runs once. */
const once = (fn: () => void): (() => void) => {
  let isFired = false;
  return () => {
    if (isFired) return;
    isFired = true;
    fn();
  };
};

const register = (manager: LayerController, id: string) =>
  manager.registerLayer({ id, name: id, layer: polygonLayer() });

/** Record how deep the view-change listeners were nested when each later view
 *  change was emitted. A queued command publishes after its triggering handler
 *  returns, so every recorded depth is 0; a nested apply publishes at depth 1. */
const observeHandlerDepth = (
  manager: LayerController,
  trigger: () => void,
): number[] => {
  const depths: number[] = [];
  let depth = 0;
  manager.events.on(
    EVENTS.LAYER_VIEW_CHANGED,
    once(() => {
      depth += 1;
      try {
        trigger();
      } finally {
        depth -= 1;
      }
    }),
  );
  manager.events.on(EVENTS.LAYER_VIEW_CHANGED, () => {
    depths.push(depth);
  });
  return depths;
};

describe("apply reentrancy", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });

  it("queues a dispatch from an event handler instead of nesting (R1)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    let nested: CommandOutcome | undefined;
    const depths = observeHandlerDepth(manager, () => {
      manager.unregisterLayer("probe");
      nested = manager.applyCommand({
        kind: COMMAND_TYPES.ABSENT,
        options: { persistMode: false, force: true },
      });
    });

    register(manager, "probe3");

    expect(depths.filter(depth => depth > 0)).toEqual([]);
    expect(nested).toMatchObject({ ok: false, reason: "commandRejection.reentrant" });
    expect(manager.layerRegistry.get("probe")).toBeUndefined();
  });

  it("queues a filter write from an event handler (R2)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    manager.registerFilterHost({
      layerId: "probe",
      source: FILTER_SOURCE.GENERIC,
      contractVersion: 1,
      host: {
        normalize: (filter: LayerFilter) => filter,
        apply: () => {},
        invalidate: () => {},
        publish: () => {},
      },
    });
    const originalDispatch = manager.dispatch.bind(manager);
    let calls = 0;
    manager.dispatch = command => {
      calls += 1;
      return originalDispatch(command);
    };
    // A persisted-legal filter: the read face now answers the layer document,
    // and an empty logical node is "no filter" there by definition.
    const filter = {
      kind: "atom",
      field: "v",
      op: "between",
      range: [1, 2],
    } as LayerFilter;
    const depths = observeHandlerDepth(manager, () => {
      manager.dispatch({
        kind: "filter",
        id: "probe",
        source: FILTER_SOURCE.GENERIC,
        value: filter,
      });
    });

    register(manager, "probe3");

    expect(calls).toBe(1);
    expect(depths.filter(depth => depth > 0)).toEqual([]);
    expect(manager.getFilterValue("probe", FILTER_SOURCE.GENERIC)).toEqual(filter);
  });

  it("logs a failing queued apply and keeps the queue running (R4)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    const warn = vi.spyOn(TEST_ENV.log, "warn");
    // The queue holds `() => this.applyCommand(cmd)` entries only, so the
    // failing entry is produced the public way: two commands fired from
    // inside a view-change handler (both queue), the first made to throw by
    // a one-shot orderDoc getter stub (the apply ports read it before the
    // effect sequence's repair guard), the second still draining after it.
    const orderDocDesc = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(manager),
      "orderDoc",
    )!;
    let docReads = 0;
    let isArmed = false;
    Object.defineProperty(manager, "orderDoc", {
      configurable: true,
      get() {
        if (isArmed) {
          docReads += 1;
          isArmed = false;
          throw new Error("queued boom");
        }
        return orderDocDesc.get!.call(this);
      },
    });
    let nested: CommandOutcome[] = [];
    const depths = observeHandlerDepth(manager, () => {
      isArmed = true;
      nested = [
        manager.applyCommand({
          kind: COMMAND_TYPES.ABSENT,
          options: { persistMode: false, force: true },
        }),
        manager.applyCommand({
          kind: COMMAND_TYPES.ABSENT,
          options: { persistMode: false, force: true },
        }),
      ];
    });
    register(manager, "probe3");

    expect(depths.filter(depth => depth > 0)).toEqual([]);
    expect(nested).toEqual([
      { ok: false, reason: "commandRejection.reentrant" },
      { ok: false, reason: "commandRejection.reentrant" },
    ]);
    expect(warn).toHaveBeenCalledWith("queued apply failed:", expect.any(Error));
    expect(docReads).toBeGreaterThanOrEqual(1);
  });

  it("runs a queued command exactly once when the handler throws (R3)", () => {
    const { manager } = initFixture({
      data: [{ id: "probe", name: "Probe", role: "overlay", layer: polygonLayer() }],
    });
    const originalUnregister = manager.unregisterLayer.bind(manager);
    let calls = 0;
    vi.spyOn(manager, "unregisterLayer").mockImplementation((id: string) => {
      calls += 1;
      return originalUnregister(id);
    });
    manager.events.on(
      EVENTS.LAYER_VIEW_CHANGED,
      once(() => {
        manager.unregisterLayer("probe");
        throw new Error("probe-boom");
      }),
    );

    // The settled operation records the handler failure instead of rethrowing,
    // so the invariant under test is the drain: the queued command runs once.
    register(manager, "probe3");
    expect(calls).toBe(1);
    expect(manager.layerRegistry.get("probe")).toBeUndefined();
  });
});
