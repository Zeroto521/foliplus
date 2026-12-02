// test/js/control/LayerControl/controller.filter.batch — frame coalescing at the controller write edge.
import { between, makeFeatures } from "./controller.fixture.js";
import { initFixture } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";
import type { FrameScheduler } from "#platform/frameBatch.js";

describe("controller filter frame batch", () => {
  it("coalesces same-frame writes before filterStore and keeps the last value", () => {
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
    ui.runtimeStore.setFilterFeatures("flt1", makeFeatures());
    const storeSpy = vi.spyOn((manager as any).filterStore, "setFilter");
    const first = between("value", [2, 5]);
    const last = between("value", [1, 5]);

    (manager as any).queueLayerFilter("flt1", first);
    (manager as any).queueLayerFilter("flt1", last);
    expect(storeSpy).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    queue.shift()?.();
    expect(storeSpy).toHaveBeenCalledExactlyOnceWith(
      "flt1",
      FILTER_SOURCE.GENERIC,
      last,
    );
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
    ui.runtimeStore.setFilterFeatures("flt2", makeFeatures());
    const storeSpy = vi.spyOn((manager as any).filterStore, "setFilter");
    const filter = between("value", [1, 5]);

    manager.setLayerFilter("flt2", filter);
    expect(storeSpy).toHaveBeenCalledExactlyOnceWith(
      "flt2",
      FILTER_SOURCE.GENERIC,
      filter,
    );
    expect(queue).toHaveLength(0);
  });
});
