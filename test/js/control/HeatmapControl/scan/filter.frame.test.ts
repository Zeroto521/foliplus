// test/js/control/HeatmapControl/scan/filter.frame — frame coalescing at the heatmap filter capability edge.
import { RANGE, USER_RANGE, makeManager, prepare } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameScheduler } from "#platform/frameBatch.js";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const manualFrame = (): { scheduler: FrameScheduler; queue: Array<() => void> } => {
  const queue: Array<() => void> = [];
  return {
    queue,
    scheduler: {
      schedule: flush => {
        queue.push(flush);
        return flush;
      },
      cancel: handle => {
        const i = queue.indexOf(handle as () => void);
        if (i >= 0) queue.splice(i, 1);
      },
    },
  };
};

const setupManager = (scheduler: FrameScheduler): HeatmapManager => {
  const manager = prepare(makeManager({}, scheduler));
  manager.renderHexagons = vi.fn() as any;
  return manager;
};

describe("heatmap filter frame batch", () => {
  it("coalesces same-source writes before the store and keeps the last value", () => {
    const { scheduler, queue } = manualFrame();
    const manager = setupManager(scheduler);
    const spy = vi.spyOn((manager as any).layerApi, "dispatch");
    manager.queueFilter(RANGE);
    manager.queueFilter(USER_RANGE);
    expect(spy).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(spy).toHaveBeenCalledExactlyOnceWith({
      kind: "filter",
      id: manager.layerId,
      source: "pts",
      value: USER_RANGE,
    });
  });

  it("keeps pending writes for two sources apart and flushes each once", () => {
    const { scheduler, queue } = manualFrame();
    const manager = setupManager(scheduler);
    const spy = vi.spyOn((manager as any).layerApi, "dispatch");
    manager.queueFilter(RANGE);
    (manager as any).selectedLayerId = "other";
    manager.queueFilter(USER_RANGE);
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenCalledWith({
      kind: "filter",
      id: manager.layerId,
      source: "pts",
      value: RANGE,
    });
    expect(spy).toHaveBeenCalledWith({
      kind: "filter",
      id: manager.layerId,
      source: "other",
      value: USER_RANGE,
    });
  });

  it("public setFilter flushes pending writes then commits synchronously", () => {
    const { scheduler, queue } = manualFrame();
    const manager = setupManager(scheduler);
    const spy = vi.spyOn((manager as any).layerApi, "dispatch");
    manager.queueFilter(RANGE);
    manager.setFilter(USER_RANGE);
    expect(queue).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(2);
    expect((manager as any).layerApi.getFilterValue(manager.layerId, "pts")).toEqual(
      USER_RANGE,
    );
  });

  it("queueFilter with no selected source drops the write", () => {
    const { scheduler, queue } = manualFrame();
    const manager = setupManager(scheduler);
    const spy = vi.spyOn((manager as any).layerApi, "dispatch");
    (manager as any).selectedLayerId = null;

    manager.queueFilter(RANGE);

    expect(queue).toHaveLength(0);
    expect((manager as any).filterFrame.pending()).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it("dispose drops pending writes without touching the store", () => {
    const { scheduler } = manualFrame();
    const manager = setupManager(scheduler);
    const spy = vi.spyOn((manager as any).layerApi, "dispatch");
    manager.queueFilter(RANGE);
    manager.disposeFilterFrame();
    expect(spy).not.toHaveBeenCalled();
    expect((manager as any).filterFrame.pending()).toBe(0);
  });

  it("clearing a committed source deletes its intent instead of writing a tombstone", () => {
    const { scheduler } = manualFrame();
    const manager = setupManager(scheduler);
    manager.setFilter(RANGE);
    expect((manager as any).layerApi.getFilterSlot(manager.layerId, "pts")?.owned).toBe(
      true,
    );
    manager.setFilter(undefined);
    // A clear is FILTER_RESET: the slot returns to the declaration (none here),
    // so ownership is gone. A tombstone would keep it owned.
    expect((manager as any).layerApi.getFilterSlot(manager.layerId, "pts")?.owned).toBe(
      false,
    );
  });
});
