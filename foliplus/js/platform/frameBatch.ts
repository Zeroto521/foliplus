// platform/frameBatch — one-shot frame coalescing with last-value-wins semantics.
//
// Deliberately narrower than rafLoop (a continuous self-rescheduling motion
// loop) and debounce (a quiet-period timer): this schedules exactly one flush
// for all writes that land before the next frame. The scheduler is injectable
// so tests can drive the queue deterministically and no rAF environment can
// still use the helper.
import { createTimers } from "./timer.js";

type FrameScheduler = {
  readonly schedule: (flush: () => void) => unknown;
  readonly cancel: (handle: unknown) => void;
};

type FrameBatch<K, V> = {
  /** Record the last value for a key and schedule one flush if none is pending. */
  add: (key: K, value: V) => void;
  /** Cancel the scheduled frame and apply every pending key synchronously. */
  flushNow: () => void;
  /** Cancel the scheduled frame and drop pending writes (owner is going away). */
  dispose: () => void;
  /** Diagnostics only: how many keys are waiting for the next flush. */
  pending: () => number;
};

const createDefaultScheduler = (): FrameScheduler => {
  const timers = createTimers();
  const name = "frameBatch";
  return {
    schedule: flush => {
      if (typeof requestAnimationFrame === "function") {
        timers.raf(name, () => flush());
      } else {
        timers.timeout(name, flush, 0);
      }
      return name;
    },
    cancel: () => timers.clear(name),
  };
};

const createFrameBatch = <K, V>(
  apply: (key: K, value: V) => void,
  scheduler: FrameScheduler = createDefaultScheduler(),
): FrameBatch<K, V> => {
  const pending = new Map<K, V>();
  let flushScheduled = false;
  let handle: unknown;
  const stop = (): void => {
    if (flushScheduled && handle !== undefined) scheduler.cancel(handle);
    flushScheduled = false;
    handle = undefined;
  };
  const flush = (): void => {
    const entries = [...pending.entries()];
    pending.clear();
    flushScheduled = false;
    handle = undefined;
    for (const [key, value] of entries) apply(key, value);
  };
  return {
    add: (key, value) => {
      pending.set(key, value);
      if (!flushScheduled) {
        flushScheduled = true;
        handle = scheduler.schedule(flush);
      }
    },
    flushNow: () => {
      stop();
      flush();
    },
    dispose: () => {
      stop();
      pending.clear();
    },
    pending: () => pending.size,
  };
};

export { createFrameBatch };
export type { FrameBatch, FrameScheduler };
