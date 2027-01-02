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
import {
  type DomainReducer,
  type LayerPath,
  PATCH_MODE,
  type PatchMode,
} from "./type.js";

/** The accepted I6 policy: 100ms, 1s, 10s, at most three retries. A transient
 *  quota/lock recovers; a permanently rejecting backend stops burning timers
 *  after the third. */
const RETRY_DELAYS_MS: readonly number[] = [100, 1000, 10000];
const DEFAULT_DEBOUNCE_MS = 100;

/** Apply every pending update in submission order. Updates captured before a
 *  drop are discarded by their epoch; a disposing owner's domain is no longer
 *  registered, so its update is skipped instead of recreating it. */
const applyPending = (state: RecordState): void => {
  // No inner re-entry guard: flushQueue is the only caller and already
  // returns while applying, so the flag is set exactly once per apply.
  state.isApplying = true;
  try {
    const ops = state.pending;
    state.pending = [];
    for (const op of ops) applyPendingOp(state, op);
  } finally {
    state.isApplying = false;
  }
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
/** True when one path is the same as, an ancestor of, or a descendant of the
 *  other. */
const pathsOverlap = (a: readonly string[], b: readonly string[]): boolean => {
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.every((segment, i) => segment === longer[i]);
};

const enqueue = (
  state: RecordState,
  domain: string,
  owner: number,
  reducer: DomainReducer<unknown>,
  mode: PatchMode = PATCH_MODE.COMPOSE,
  paths: readonly LayerPath[] | null = null,
): void => {
  // A new update gets a fresh retry budget: the failure belonged to the
  // previous write, not to this one.
  state.retries = 0;
  state.isTerminal = false;
  if (mode === PATCH_MODE.REPLACE) {
    // Replace only this owner's pending entries whose write scope overlaps the
    // new one. A partially overlapping entry is narrowed, never replayed.
    for (const op of state.pending) {
      if (op.domain !== domain || op.owner !== owner) continue;
      for (let i = op.entries.length - 1; i >= 0; i -= 1) {
        const entry = op.entries[i]!;
        if (entry.paths === null || paths === null) {
          op.entries.splice(i, 1);
          continue;
        }
        const kept = entry.paths.filter(
          path => !paths.some(next => pathsOverlap(path, next)),
        );
        if (kept.length === 0) op.entries.splice(i, 1);
        else if (kept.length !== entry.paths.length) {
          op.entries[i] = { ...entry, paths: kept };
        }
      }
    }
    state.pending = state.pending.filter(op => op.entries.length > 0);
  }
  const last = state.pending[state.pending.length - 1];
  if (last?.domain === domain && last.owner === owner && last.epoch === state.epoch) {
    last.entries.push({ paths, reducer, mode });
  } else {
    state.pending.push({
      domain,
      owner,
      epoch: state.epoch,
      entries: [{ paths, reducer, mode }],
    });
  }
  schedule(state, state.debounceMs);
};

/** Write the authority after a failed save, backing off. The dirty set stays:
 *  a retry writes the latest authority, not a replay of an old envelope. */
const scheduleRetry = (state: RecordState): void => {
  if (state.retries >= state.retryDelaysMs.length) {
    state.isTerminal = true;
    reportFailure(
      state,
      "persistence write failed after retries",
      // A refusing codec is the cause when there was one; a backend that only
      // returned false left no exception to preserve.
      state.writeError ?? new Error("storage rejected every write"),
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
const flushQueue = (state: RecordState, isManual: boolean): boolean => {
  // A reducer that flushes re-entrantly must not recurse: its nested write is
  // queued and applied by the next flush.
  if (state.isApplying) return false;
  cancel(state);
  applyPending(state);
  if (state.dirty.size === 0) return true;
  const ok = writeRecordState(state);
  if (ok) {
    state.retries = 0;
    state.isTerminal = false;
    return true;
  }
  state.stats.failures += 1;
  if (isManual) {
    state.retries = 0;
    state.isTerminal = false;
  }
  if (!state.isTerminal) scheduleRetry(state);
  return false;
};

/** The synchronous path (order funnel, filter gesture): apply this owner's
 *  update in order with everything already pending, then write immediately. */
const submitSyncOp = (
  state: RecordState,
  domain: string,
  owner: number,
  reducer: DomainReducer<unknown>,
  paths: readonly LayerPath[] | null = null,
): boolean => {
  enqueue(state, domain, owner, reducer, PATCH_MODE.COMPOSE, paths);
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
