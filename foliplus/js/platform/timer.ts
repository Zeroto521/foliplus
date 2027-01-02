// platform/timer — named timers with one owner and one dispose point.
import type { Timers } from "./type.js";

// Every control schedules delayed work — a debounced repaint, a preview that
// closes itself, a hint that expires — and each site writes its own cleanup.
// That cleanup is only as complete as the author's memory: a repaint timer that
// outlived its panel (the #1367 leak) is one instance of the shape.
//
// This is the OWNERSHIP primitive, not another scheduling helper. The two
// neighbouring modules own call shapes, and must not grow this duty:
//
//   - platform/debounce   owns one call, coalesced to the last invocation;
//   - platform/throttle   owns one call, coalesced into one animation frame.
//
// Neither can answer "dispose everything this owner scheduled", and a control
// that needs three different delays would need three of them plus the bookkeeping
// this file exists to remove. One name per timer is what makes a teardown
// enumerable and a leak reportable: "opacity:L3" says which timer survived.
//
// Compose with the existing teardown, do not build a second mechanism: the
// panel registers the disposer as a step of its scope —
// `scope.step("timers", () => timers.dispose())` — and a manager calls
// `dispose()` from its own destroy. #platform/finalize stays the runner.
//
// Late registration runs in OPPOSITE directions here and in the scope, on
// purpose — the asymmetry is the contract, not something to smooth over:
//
//   - a scope step registered after `dispose` runs AT ONCE: late teardown work
//     must not be stranded, or a subscription taken during teardown leaks;
//   - a timer registered after `dispose` is DROPPED: a timer is an effect on
//     the owner's state, so running it once the owner is gone is precisely the
//     leak this file exists to prevent.
//
// Delivered teardown runs; late effects do not.

// One name, one live timer: scheduling a live name disposes the previous timer
// first, so a fast re-schedule cannot leave two pending callbacks behind.
//
// After dispose, scheduling is DROPPED — not run. Every timer here is an effect
// on its owner's state, and an owner that was torn down must not have its
// effects fire afterwards; that is the leak this file exists to prevent. A late
// `clear` or `dispose` is a no-op, so a shared teardown path cannot
// double-dispose.

/** The three timer handle kinds. The table is the only source of the strings:
 *  the handle unions index it and every construction / compare below uses its
 *  members. */
const TIMER_KIND = {
  TIMEOUT: "timeout",
  INTERVAL: "interval",
  RAF: "raf",
} as const;

/** One live timer: the id and how to dispose of it. A timeout also keeps its
 *  callback and the one dispatcher, so rescheduling a live name reuses them
 *  instead of allocating a handle and two closures per call. */
type TimeoutHandle = {
  readonly kind: typeof TIMER_KIND.TIMEOUT;
  /** The one dispatcher: it leaves the map first (so a re-schedule from inside
   *  the callback is not cancelled by its own release) and calls the latest
   *  `callback`. */
  readonly fire: () => void;
  callback: () => void;
  id: ReturnType<typeof setTimeout>;
};

type TimerHandle =
  | TimeoutHandle
  | {
      readonly kind: typeof TIMER_KIND.INTERVAL;
      readonly id: ReturnType<typeof setInterval>;
    }
  | { readonly kind: typeof TIMER_KIND.RAF; readonly id: number };

/** Dispose of a handle whatever kind it is. */
const cancel = (handle: TimerHandle): void => {
  if (handle.kind === TIMER_KIND.TIMEOUT) clearTimeout(handle.id);
  else if (handle.kind === TIMER_KIND.INTERVAL) clearInterval(handle.id);
  else cancelAnimationFrame(handle.id);
};

/** Create an empty timer owner. One per teardown owner (a LayerUI, a manager). */
const createTimers = (): Timers => {
  const live = new Map<string, TimerHandle>();
  let isDisposedFlag = false;

  /** Drop one live timer. No-op for a name that is not scheduled. */
  const dispose = (name: string): void => {
    const handle = live.get(name);
    if (!handle) return;
    live.delete(name);
    cancel(handle);
  };

  /** One entry point for every scheduled timer: dispose the previous timer,
   *  then schedule its replacement. */
  const schedule = (name: string, createHandle: () => TimerHandle): void => {
    if (isDisposedFlag) return;
    dispose(name);
    live.set(name, createHandle());
  };

  return {
    get isDisposed() {
      return isDisposedFlag;
    },
    timeout(name, fn, ms) {
      if (isDisposedFlag) return;
      const existing = live.get(name);
      if (existing?.kind === TIMER_KIND.TIMEOUT) {
        // Reschedule in place: a debounce resets the same timer on every patch.
        clearTimeout(existing.id);
        existing.callback = fn;
        existing.id = setTimeout(existing.fire, ms);
        return;
      }
      if (existing) dispose(name);
      const fire = (): void => {
        live.delete(name);
        handle.callback();
      };
      const handle: TimeoutHandle = {
        kind: TIMER_KIND.TIMEOUT,
        callback: fn,
        fire,
        id: setTimeout(fire, ms),
      };
      live.set(name, handle);
    },
    interval(name, fn, ms) {
      schedule(name, () => ({
        kind: TIMER_KIND.INTERVAL,
        id: setInterval(fn, ms),
      }));
    },
    raf(name, fn) {
      schedule(name, () => ({
        kind: TIMER_KIND.RAF,
        id: requestAnimationFrame(time => {
          live.delete(name);
          fn(time);
        }),
      }));
    },
    clear(name) {
      dispose(name);
    },
    names() {
      return [...live.keys()];
    },
    dispose() {
      if (isDisposedFlag) return;
      isDisposedFlag = true;
      for (const handle of live.values()) cancel(handle);
      live.clear();
    },
  };
};

export { createTimers };
