// LayerControl ui/lifecycle.ts — the teardown contract: one ordered step list,
// every subscription released exactly once, and the container-less exit kept.
import { asDouble } from "#test/control/fixture.js";
import { initFixture } from "./fixture.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { createPanelHost } from "#control/LayerControl/ui/lifecycle.js";

/** The teardown flushes through the core barrel now, so the observation point
 *  is that export: the mock keeps the real implementation and only records it. */
const flushMock = vi.hoisted(() => vi.fn());
vi.mock("#core/layer/index.js", async importOriginal => {
  const actual = await importOriginal<typeof import("#core/layer/index.js")>();
  return {
    ...actual,
    flushLayerDoc: (map: Parameters<typeof actual.flushLayerDoc>[0]) => {
      flushMock(map);
      return actual.flushLayerDoc(map);
    },
  };
});

const LIFECYCLE = join(
  process.cwd(),
  "foliplus",
  "js",
  "control",
  "LayerControl",
  "ui",
  "lifecycle.ts",
);

/** The ordered step literals of the private teardown scope, read from source.
 *  The scope is not exported; its source order is the contract, and the
 *  container-less branch returns before the container steps are added. */
const teardownStepNames = (): string[] => {
  const source = readFileSync(LIFECYCLE, "utf8").replace(/\r\n/g, "\n");
  const start = source.indexOf(
    "const createTeardownScope = (ui: LayerUI): PanelScope => {",
  );
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start);
  const end = body.indexOf("\n};");
  expect(end).toBeGreaterThan(0);
  return [
    ...body.slice(0, end).matchAll(/(?:scope\.(?:step|add)|listenerStep)\("([^"]+)"/g),
  ].map(match => match[1]);
};

describe("LayerUI teardown — the ordered scope", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = initFixture());
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("registers every step in the contract's execution order", () => {
    // The fixed prefix is the order the teardown contract states; the signal
    // block keeps the bind order, and the scheduler release comes last. The
    // container-less branch returns early in the source, so its scheduler
    // release appears before the container steps there.
    expect(teardownStepNames()).toEqual([
      "clear-drag-state",
      "release-timers",
      "unsubscribe-escape",
      "release-style-apply-owner",
      "close-more-menu",
      "close-style-panel",
      "close-attrs-panel",
      "close-filter-panel",
      "finish-rename",
      "dismiss-focus",
      "clear-focus-auto-cancel",
      "off-change",
      "off-click",
      "off-focusin",
      "off-focusout",
      "off-dragstart",
      "off-dragover",
      "off-dragleave",
      "off-drop",
      "off-dragend",
      "off-dblclick",
      "off-more-click",
      "off-more-map-click",
      "off-zoomend",
      "clear-active-item",
      "destroy-list-cursor",
      "interaction-cleanup",
      "geometry-marquee-cleanup",
      "flush-persistence",
      "flush-control-state",
      "reset-handlers",
      "unsubscribe-count-change",
      "unsubscribe-control-attached",
      "reset-signal-list",
      "release-style-apply-owner",
    ]);
  });

  it("subscribes to the documented layer signals, each as its own step", () => {
    // A dropped unsubscribe used to be invisible; pinning the subscription
    // list makes a missing one show up here as a gap instead of a leak.
    expect(ui.unsubscribeLayerSignals.map(subscription => subscription.name)).toEqual([
      // The eight row/role/order/capability/basemap signals are now one
      // versioned view subscription; filter and overlay-clear keep their own
      // contracts. Two clears, not one per surface: the state machine closes
      // whichever surface is open and the focus spotlight is its own map state.
      "layer/view-changed",
      "layer/filter-changed",
      "control/overlay-clear",
      "control/overlay-clear",
    ]);
  });

  it("releases every subscription exactly once", () => {
    const released: Array<[string, ReturnType<typeof vi.fn>]> = [];
    ui.unsubscribeLayerSignals = ui.unsubscribeLayerSignals.map(subscription => {
      const off = vi.fn(subscription.off);
      released.push([subscription.name, off]);
      return { name: subscription.name, off };
    });
    const countOff = vi.fn(ui.unsubscribeCountChange as () => void);
    ui.unsubscribeCountChange = countOff;
    released.push(["count-change", countOff]);
    const attachedOff = vi.fn(ui.unsubscribeControlAttached as () => void);
    ui.unsubscribeControlAttached = attachedOff;
    released.push(["control-attached", attachedOff]);
    const escapeOff = vi.fn(ui.unsubscribeEscape as () => void);
    ui.unsubscribeEscape = escapeOff;
    released.push(["escape", escapeOff]);
    const flush = flushMock;
    flush.mockClear();

    ui.unbindEvents();

    for (const [name, off] of released) {
      expect(off, name).toHaveBeenCalledTimes(1);
    }
    // Both persistence steps now flush the same core record: the intent
    // adapter's step and the control-state step.
    expect(flush).toHaveBeenCalledTimes(2);
    expect(ui.unsubscribeLayerSignals).toEqual([]);
    expect(ui.unsubscribeCountChange).toBeNull();
    expect(ui.unsubscribeControlAttached).toBeNull();
  });

  it("a throwing step does not skip the ones behind it", () => {
    const lateOffs: Array<ReturnType<typeof vi.fn>> = [];
    ui.unsubscribeLayerSignals = ui.unsubscribeLayerSignals.map(subscription => {
      const off = vi.fn(subscription.off);
      lateOffs.push(off);
      return { name: subscription.name, off };
    });
    // flush-persistence sits before the subscription steps in the order: its
    // failure must be reported without shortening the teardown.
    flushMock.mockImplementationOnce(() => {
      throw new Error("flush failed");
    });

    expect(() => ui.unbindEvents()).toThrow("flush failed");
    for (const off of lateOffs) expect(off).toHaveBeenCalledTimes(1);
  });

  it("without a container: only the pre-steps and the scheduler release run", () => {
    const signalOffs = ui.unsubscribeLayerSignals.map(subscription =>
      vi.fn(subscription.off),
    );
    ui.unsubscribeLayerSignals = ui.unsubscribeLayerSignals.map(
      (subscription, index) => ({
        name: subscription.name,
        off: signalOffs[index] as () => void,
      }),
    );
    const countOff = vi.fn(ui.unsubscribeCountChange as () => void);
    ui.unsubscribeCountChange = countOff;
    flushMock.mockClear();
    const flush = flushMock;
    ui.c.uiContainer = null as unknown as HTMLElement;

    ui.unbindEvents();

    expect(flush).not.toHaveBeenCalled();
    expect(countOff).not.toHaveBeenCalled();
    for (const off of signalOffs) expect(off).not.toHaveBeenCalled();
  });

  it("releases the focus auto-cancel listeners as a teardown step", () => {
    // The focus subsystem binds its own map move/zoom listeners; the scope
    // collects their release so a throw elsewhere in the teardown cannot
    // strand them. The handle is idempotent, so dismiss-focus having run
    // first does not make this a double-detach.
    const release = vi.fn();
    ui.focusController.autoCancelCleanup = release;

    ui.unbindEvents();

    expect(release).toHaveBeenCalledTimes(1);
  });

  it("disposes the panel's timer owner as a teardown step", () => {
    const timers = ui.timers;
    expect(timers.isDisposed).toBe(false);

    ui.unbindEvents();

    expect(timers.isDisposed).toBe(true);
  });

  it("drops a timer scheduled before teardown instead of running it late", () => {
    vi.useFakeTimers();
    const landed = vi.fn();
    ui.timers.timeout("probe", landed, 50);

    ui.unbindEvents();
    vi.advanceTimersByTime(100);

    expect(landed).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("panel host teardown — the destroy transaction order", () => {
  // The 16-step order is contract, not implementation detail: five adjacent
  // pairs are non-swappable. Drive the real teardown with every step throwing
  // and read the failure callback: finalize keeps running the list, so the
  // reported names ARE the execution order. Nothing is exported just for this.
  const order: string[] = [];
  const noop = (): void => {};
  const deps = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "logOf") {
          return () => ({
            warn: (message: string) => {
              const match = /destroy step "(.*)" threw/.exec(message);
              if (match) order.push(match[1]);
            },
          });
        }
        if (prop === "onIconReplayOf") return () => noop;
        if (
          prop === "markDestroyed" ||
          prop === "clearUi" ||
          prop === "clearUiContainer" ||
          prop === "clearRegistry" ||
          prop === "resetPendingRegistrations" ||
          prop === "clearSurfaceIndex" ||
          prop === "clearCapabilitySnapshot"
        ) {
          return noop;
        }
        // Every step port throws, so every step reports its name.
        return () => {
          throw new Error("boom");
        };
      },
    },
  );

  beforeAll(() => {
    // Both persistence steps call the core flush directly, so the throwing
    // port above cannot report them: the mock is the only seam that can.
    flushMock.mockImplementation(() => {
      throw new Error("boom");
    });
    createPanelHost(asDouble<Parameters<typeof createPanelHost>[0]>(deps)).teardown();
  });

  it("pins the 16 destroy steps in execution order", () => {
    expect(order).toEqual([
      "release-style-applies",
      "detach-layeradd",
      "detach-layerremove",
      "cancel-enforce",
      "flush-filter-frame",
      "dispose-filter-frame",
      "flush-persistence",
      "flush-control-state",
      "destroy-label",
      "unbind-ui",
      "flush-persistence-final",
      "destroy-control-state",
      "dispose-layer-persistence",
      "clear-container",
      "destroy-panes",
      "install-stub-api",
    ]);
  });

  it("keeps the non-swappable adjacent pairs in order", () => {
    const at = (name: string): number => order.indexOf(name);
    // A flush before the ui teardown that can schedule the last write, and a
    // final flush after it: nothing may be dropped between the two.
    expect(at("flush-persistence")).toBeLessThan(at("unbind-ui"));
    expect(at("unbind-ui")).toBeLessThan(at("flush-persistence-final"));
    expect(at("flush-control-state")).toBeLessThan(at("destroy-control-state"));
    // The intent handle is released after the last flush and before the
    // LayerApi slot is torn down, so a remount can claim the same paths.
    expect(at("destroy-control-state")).toBeLessThan(at("dispose-layer-persistence"));
    expect(at("dispose-layer-persistence")).toBeLessThan(at("install-stub-api"));
    // Listeners first, then the debounce they can reschedule.
    expect(at("detach-layeradd")).toBeLessThan(at("cancel-enforce"));
    expect(at("detach-layerremove")).toBeLessThan(at("cancel-enforce"));
    // The map must end with a valid LayerApi even when everything failed.
    expect(order.at(-1)).toBe("install-stub-api");
  });

  it("swapping the two persistence flushes is visible", () => {
    // Negative control for the pin above: the pair assertion reads positions,
    // so a swapped order must fail it.
    const swapped = [...order];
    const flush = swapped.indexOf("flush-persistence");
    const final = swapped.indexOf("flush-persistence-final");
    [swapped[flush], swapped[final]] = [swapped[final], swapped[flush]];
    expect(swapped.indexOf("flush-persistence")).toBeGreaterThan(
      swapped.indexOf("flush-persistence-final"),
    );
    expect(swapped).not.toEqual(order);
  });
});
