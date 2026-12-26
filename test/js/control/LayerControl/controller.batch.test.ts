// test/js/control/LayerControl/controller.filter.batch — frame coalescing at the controller write edge.
import { between, makeFeatures } from "./controller.fixture.js";
import { initFixture } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";
import type { FrameScheduler } from "#platform/frameBatch.js";

describe("controller filter frame batch", () => {
  it("coalesces same-frame writes before the filter runtime and keeps the last value", () => {
    const queue: Array<() => void> = [];
    const scheduler: FrameScheduler = {
      schedule: flush => {
        queue.push(flush);
        return flush;
      },
      cancel: handle => {
        const i = queue.indexOf(handle as () => void);
        if (i >= 0) queue.splice(i, 1);
      },
    };
    const { manager, ui } = initFixture({
      filterScheduler: scheduler,
      data: [{ id: "flt1", name: "Flt", role: "overlay" }],
    });
    ui.c.filterCache.setFeatures("flt1", makeFeatures());
    const storeSpy = vi.spyOn(manager, "dispatch");
    const first = between("value", [2, 5]);
    const last = between("value", [1, 5]);

    // The coalescing write edge is the record's filterSetter (the public
    // face of the private queueLayerFilter).
    const record = manager.layerRegistry.get("flt1")!;
    record.filterSetter!(first);
    record.filterSetter!(last);
    expect(storeSpy).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(storeSpy).toHaveBeenCalledExactlyOnceWith({
      kind: "filter",
      id: "flt1",
      source: FILTER_SOURCE.GENERIC,
      value: last,
    });
  });

  it("public setLayerFilter commits before returning", () => {
    const queue: Array<() => void> = [];
    const scheduler: FrameScheduler = {
      schedule: flush => {
        queue.push(flush);
        return flush;
      },
      cancel: handle => {
        const i = queue.indexOf(handle as () => void);
        if (i >= 0) queue.splice(i, 1);
      },
    };
    const { manager, ui } = initFixture({ filterScheduler: scheduler });
    ui.c.filterCache.setFeatures("flt2", makeFeatures());
    const storeSpy = vi.spyOn(manager, "dispatch");
    const filter = between("value", [1, 5]);

    manager.setLayerFilter("flt2", filter);
    expect(storeSpy).toHaveBeenCalledExactlyOnceWith({
      kind: "filter",
      id: "flt2",
      source: FILTER_SOURCE.GENERIC,
      value: filter,
    });
    expect(queue).toHaveLength(0);
  });
});
