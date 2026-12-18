// test/js/control/MeasureControl/manager/filter.frame — frame coalescing at the measure filter capability edge.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import { addMeasurements, createLayersOpts, filter } from "./index.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";
import type { FrameScheduler } from "#platform/frameBatch.js";
import * as CONST from "#control/MeasureControl/const.js";

afterEach(resetMeasureControlState);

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

describe("measure filter frame batch", () => {
  it("coalesces panel writes before the store and keeps the last value", () => {
    const { scheduler, queue } = manualFrame();
    const { manager, map } = makeManager({ filterFrame: scheduler });
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const spy = vi.spyOn((manager as any).filterApi, "dispatch");
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    opts.filterSetter(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect(spy).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(spy).toHaveBeenCalledExactlyOnceWith({
      kind: "filter",
      id: manager.layerId,
      source: FILTER_SOURCE.MEASURE,
      value: filter([CONST.MEASURE_MODE.DISTANCE]),
    });
  });

  it("public setFilter flushes pending writes then commits synchronously", () => {
    const { scheduler } = manualFrame();
    const { manager } = makeManager({ filterFrame: scheduler });
    addMeasurements(manager);
    const spy = vi.spyOn((manager as any).filterApi, "dispatch");
    manager.queueFilter(filter([CONST.MEASURE_MODE.MARKER]));
    manager.setFilter(filter([CONST.MEASURE_MODE.POLYGON]));
    expect(spy).toHaveBeenCalledTimes(2);
    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.POLYGON]),
    );
  });

  it("dispose drops pending writes", () => {
    const { scheduler } = manualFrame();
    const { manager } = makeManager({ filterFrame: scheduler });
    addMeasurements(manager);
    const spy = vi.spyOn((manager as any).filterApi, "dispatch");
    manager.queueFilter(filter([CONST.MEASURE_MODE.MARKER]));
    manager.disposeFilterFrame();
    expect(spy).not.toHaveBeenCalled();
    expect((manager as any).filterFrame.pending()).toBe(0);
  });
});
