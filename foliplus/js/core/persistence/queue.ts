// core/persistence/queue — ordered pending updates, debounce, flush and retry.
//
// One queue per record. Pending updates keep their submission order across
// domains and owners; only consecutive updates from the same owner on the same
// domain are composed into one pure reducer. A flush applies the whole queue in
// memory, then serializes and writes the record exactly once. A failed write
// keeps the dirty state (the in-memory authority is already correct), retries
// with backoff and finally reports one terminal failure without blocking later
// writes.
import {
  type RecordState,
  applyPendingOp,
  reportFailure,
  writeRecordState,
} from "./record.js";
import type { DomainReducer } from "./type.js";

/** The accepted I6 policy: 100ms, 1s, 10s, at most three retries. A transient
 *  quota/lock recovers; a permanently rejecting backend stops burning timers
 *  after the third. */
const RETRY_DELAYS_MS: readonly number[] = [100, 1000, 10000];
const DEFAULT_DEBOUNCE_MS = 100;

/** Apply every pending update in submission order. Updates captured before a
 *  drop are discarded by their epoch; a disposing owner's domain is no longer
 *  registered, so its update is skipped instead of recreating it. */
const applyPending = (state: RecordState): void => {
  const ops = state.pending;
  state.pending = [];
  for (const op of ops) applyPendingOp(state, op);
};

/** The one timer name per record: the timer owner replaces a live timer under
 *  the same name, so a record can never leave two pending flushes behind. */
const FLUSH_TIMER = "flush";

/** Schedule one flush through the record's timer owner. Like a debounce, a
 *  second update inside the window restarts it. */
const schedule = (state: RecordState, delay: number): void => {
  state.timers.timeout(FLUSH_TIMER, () => flushQueue(state, false), delay);
};

const cancel = (state: RecordState): void => {
  state.timers.clear(FLUSH_TIMER);
};

/** Submit one owner update. Consecutive updates of the same owner and domain
 *  compose (pure reducers); a different owner or domain keeps its own entry so
 *  the apply order is exactly the submission order. */
const enqueue = (
  state: RecordState,
  domain: string,
  owner: number,
  reducer: DomainReducer<unknown>,
  mode: "compose" | "replace" = "compose",
): void => {
  // A new update gets a fresh retry budget: the failure belonged to the
  // previous write, not to this one.
  state.retries = 0;
  state.terminal = false;
  const last = state.pending[state.pending.length - 1];
  if (last?.domain === domain && last.owner === owner && last.epoch === state.epoch) {
    // An absolute patch supersedes the earlier ones from the same owner: only
    // the last reducer can contribute. An incremental one still composes.
    if (mode === "replace") last.reducers.length = 0;
    last.reducers.push(reducer);
  } else {
    state.pending.push({ domain, owner, epoch: state.epoch, reducers: [reducer] });
  }
  schedule(state, state.debounceMs);
};

/** Write the authority after a failed save, backing off. The dirty set stays:
 *  a retry writes the latest authority, not a replay of an old envelope. */
const scheduleRetry = (state: RecordState): void => {
  if (state.retries >= state.retryDelaysMs.length) {
    state.terminal = true;
    reportFailure(
      state,
      "persistence write failed after retries",
      new Error("storage rejected every write"),
      state.retryDelaysMs.length + 1,
    );
    return;
  }
  const delay = state.retryDelaysMs[state.retries]!;
  state.retries += 1;
  state.stats.retries += 1;
  schedule(state, delay);
};

/** Apply the queue and write once. `manual` is the owner-driven flush: it may
 *  retry after the terminal failure and restarts the backoff budget. */
const flushQueue = (state: RecordState, manual: boolean): boolean => {
  cancel(state);
  applyPending(state);
  if (state.dirty.size === 0) return true;
  const ok = writeRecordState(state);
  if (ok) {
    state.retries = 0;
    state.terminal = false;
    return true;
  }
  state.stats.failures += 1;
  if (manual) {
    state.retries = 0;
    state.terminal = false;
  }
  if (!state.terminal) scheduleRetry(state);
  return false;
};

/** The synchronous path (order funnel, filter gesture): apply this owner's
 *  update in order with everything already pending, then write immediately. */
const submitSyncOp = (
  state: RecordState,
  domain: string,
  owner: number,
  reducer: DomainReducer<unknown>,
): boolean => {
  enqueue(state, domain, owner, reducer);
  return flushQueue(state, true);
};

export {
  DEFAULT_DEBOUNCE_MS,
  RETRY_DELAYS_MS,
  cancel,
  enqueue,
  flushQueue,
  submitSyncOp,
};
