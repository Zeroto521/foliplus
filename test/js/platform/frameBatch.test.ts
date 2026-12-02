// test/js/platform/frameBatch — one-shot frame coalescing semantics.
import { describe, expect, it, vi } from "vitest";
import { createFrameBatch, type FrameScheduler } from "#platform/frameBatch.js";

const manual = () => {
  const queue: Array<() => void> = [];
  const cancel = vi.fn((handle: unknown) => {
    const i = queue.indexOf(handle as () => void);
    if (i >= 0) queue.splice(i, 1);
  });
  const scheduler: FrameScheduler = {
    schedule: flush => {
      queue.push(flush);
      return flush;
    },
    cancel,
  };
  return { scheduler, queue, cancel, tick: () => queue.shift()?.() };
};

describe("frame batch", () => {
  it("coalesces same-frame writes to the last value", () => {
    const { scheduler, tick } = manual();
    const apply = vi.fn();
    const batch = createFrameBatch<string, string>(apply, scheduler);
    for (const value of ["a", "b", "c", "d", "e"]) batch.add("one", value);
    expect(batch.pending()).toBe(1);
    expect(apply).not.toHaveBeenCalled();
    tick();
    expect(apply).toHaveBeenCalledExactlyOnceWith("one", "e");
    expect(batch.pending()).toBe(0);
  });

  it("flushes each key once with independent last values", () => {
    const { scheduler, tick } = manual();
    const apply = vi.fn();
    const batch = createFrameBatch<string, string>(apply, scheduler);
    batch.add("a", "1");
    batch.add("b", "x");
    batch.add("a", "2");
    tick();
    expect(apply.mock.calls).toEqual([
      ["a", "2"],
      ["b", "x"],
    ]);
  });

  it("flushNow applies synchronously and cancels the armed frame", () => {
    const { scheduler, queue, cancel } = manual();
    const apply = vi.fn();
    const batch = createFrameBatch<string, string>(apply, scheduler);
    batch.add("one", "v");
    batch.flushNow();
    expect(apply).toHaveBeenCalledExactlyOnceWith("one", "v");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
    expect(batch.pending()).toBe(0);
  });

  it("dispose cancels pending work and drops the queue", () => {
    const { scheduler, queue, cancel, tick } = manual();
    const apply = vi.fn();
    const batch = createFrameBatch<string, string>(apply, scheduler);
    batch.add("one", "v");
    batch.dispose();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(batch.pending()).toBe(0);
    tick();
    expect(apply).not.toHaveBeenCalled();
    expect(queue).toHaveLength(0);
  });
});
