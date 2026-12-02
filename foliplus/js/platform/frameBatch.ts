// platform/frameBatch — one-shot frame coalescing with last-value-wins semantics.
//
// Deliberately narrower than rafLoop (a continuous self-rescheduling motion
// loop) and debounce (a quiet-period timer): this schedules exactly one flush
// for all writes that land before the next frame. The scheduler is injectable
// so tests can drive the queue deterministically and no rAF environment can
// still use the helper.
type FrameScheduler = {
  readonly schedule: (flush: () => void) => unknown;
  readonly cancel: (handle: unknown) => void;
};

type FrameBatch<K, V> = {
  /** Record the last value for a key and arm one flush if none is armed. */
  add: (key: K, value: V) => void;
  /** Cancel the armed frame and apply every pending key synchronously. */
  flushNow: () => void;
  /** Cancel the armed frame and drop pending writes (owner is going away). */
  dispose: () => void;
  /** Diagnostics only: how many keys are waiting for the next flush. */
  pending: () => number;
};

const defaultScheduler: FrameScheduler = {
  schedule: flush =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => flush())
      : setTimeout(flush, 0),
  cancel: handle => {
    if (typeof cancelAnimationFrame === "function" && typeof handle === "number") {
      cancelAnimationFrame(handle);
    } else {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    }
  },
};

const createFrameBatch = <K, V>(
  apply: (key: K, value: V) => void,
  scheduler: FrameScheduler = defaultScheduler,
): FrameBatch<K, V> => {
  const pending = new Map<K, V>();
  let armed = false;
  let handle: unknown;
  const stop = (): void => {
    if (armed && handle !== undefined) scheduler.cancel(handle);
    armed = false;
    handle = undefined;
  };
  const flush = (): void => {
    const entries = [...pending.entries()];
    pending.clear();
    armed = false;
    handle = undefined;
    for (const [key, value] of entries) apply(key, value);
  };
  return {
    add: (key, value) => {
      pending.set(key, value);
      if (!armed) {
        armed = true;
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
