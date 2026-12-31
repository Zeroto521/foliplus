// control/LayerControl/ui/scope — the panel's teardown as one named, ordered scope.
import { finalize } from "#platform/finalize.js";
import type { FinalizeFailure, FinalizeResult } from "#platform/type.js";

// A panel teardown is a list of things that must all happen: drop the gesture
// state, release the timers, close the open overlays, detach every listener and
// subscription, flush persistence, release the scheduler. Written as an inline
// body, that list is only as complete as the author's memory — this control's
// teardown had 29 subscriptions and two hand-written exit branches, and a
// missing `off()` was silent: nothing failed, the subscriber simply outlived
// the panel.
//
// A scope makes the list enumerable in one place and runs it through
// #platform/finalize, so the two properties the manual sequence lacked hold by
// construction:
//
//   order      — steps run in registration order, which is the order the
//                teardown contract states (a test pins the names);
//   isolation  — a throwing step never skips the steps behind it, and
//                `dispose` returns the failures instead of losing them.
//
// Scope vs finalize: finalize is the runner and owns the contract above; the
// scope is the registration surface that feeds it — `add` additionally models a
// subscription, so its `off` is idempotent and can be handed to a third party
// that may unsubscribe before the panel is torn down. Do not re-derive the
// runner here; do not inline a second teardown list beside the scope.

/** One subscription step: the name is what a failure is reported against. */
interface ScopeSubscription {
  readonly name: string;
  readonly off: () => void;
}

/** Collects teardown steps in execution order and runs them once. */
interface PanelScope {
  /** True once `dispose` ran; a step registered after that runs immediately. */
  readonly isDisposed: boolean;
  /**
   * Register one teardown step. Registration order IS execution order.
   * A step registered after `dispose` runs at once — a late registration must
   * not strand the work it was meant to release.
   */
  step(name: string, run: () => void): void;
  /**
   * Register an unsubscribe as its own step and return an idempotent `off`.
   * Calling the returned handle detaches now and drops the queue entry, so the
   * dispose that follows never calls it a second time; a dispose first makes
   * the handle a no-op.
   */
  add(name: string, off: () => void): () => void;
  /** The registered step names in execution order (the order contract). */
  names(): string[];
  /**
   * Run every step once, in order, isolating failures. Idempotent: a second
   * call is a no-op with no failures. Never throws — callers that owe an
   * exception call `throwIfFailed()` on the result.
   */
  dispose(report?: (failure: FinalizeFailure) => void): FinalizeResult;
}

/** Create an empty scope. One scope per teardown owner (a LayerUI). */
const createScope = (): PanelScope => {
  const steps: Array<{ name: string; run: () => void }> = [];
  let isDisposed = false;
  const scope: PanelScope = {
    get isDisposed() {
      return isDisposed;
    },
    step(name, run) {
      if (isDisposed) {
        run();
        return;
      }
      steps.push({ name, run });
    },
    add(name, off) {
      let isLive = true;
      // One liveness owner: the queued step. The handle only decides whether the
      // entry is still queued — dropping it keeps names() honest — and then runs
      // the step, which is what actually releases the subscription. So the two
      // ways a release can already have happened (a second handle call, or a
      // dispose that ran the queue) converge on the same no-op, and neither
      // path needs a second guard of its own.
      const wrapped = () => {
        if (!isLive) return;
        isLive = false;
        off();
      };
      const unsubscribe = () => {
        // Do not "optimise" this into a Map<handle, step>: entries leave the
        // queue through splice (dispose drains it), so the Map would have to be
        // kept in sync with the array — a second source of truth for the same
        // queue, which is the double state this scope exists to remove. The
        // queue is constant-sized (fewer than 50 entries) and one lookup per
        // handle call is O(n) over that constant.
        const index = steps.findIndex(entry => entry.run === wrapped);
        if (index !== -1) steps.splice(index, 1);
        wrapped();
      };
      scope.step(name, wrapped);
      return unsubscribe;
    },
    names() {
      return steps.map(entry => entry.name);
    },
    dispose(report) {
      if (isDisposed) return finalize([]);
      isDisposed = true;
      const queued = steps.splice(0, steps.length);
      return finalize(
        queued.map(entry => [entry.name, entry.run] as const),
        report,
      );
    },
  };
  return scope;
};

export { createScope };
export type { PanelScope, ScopeSubscription };
