// core/geocode/rateLimit — Shared rate-limit primitives for geocoding.
//
// Every request to a provider — through the geocoder's strictly-serialized
// queue or through component paths (e.g. SearchControl's suggestions) —
// records a timestamp on a provider-wide, page-global table. The queue and
// component windows both consult that table, so a provider's rate limit is
// honored across call paths and across maps, not per path (Nominatim's
// 1 req/s is a server-side global limit).
//
// Tasks are strictly serialized: the next task does not start until the
// previous one has settled.
//
// The tables and the clock are injected (RateLimitState): core/geocode/runtime
// owns the one production instance, and a test can hand in its own without
// touching the page-global one.

/** The provider-wide clock and interval tables a throttle queue reads. */
interface RateLimitState {
  /** Current time in ms epoch (injectable so tests need no real clock). */
  now(): number;
  /** Last recorded request time for a provider id (0 when none yet). */
  lastRequestAt(id: string): number;
  /** Record a request for a provider id; returns the timestamp stored. */
  markRequest(id: string, at?: number): number;
  /** The strictest minimum interval declared for a provider id, after
   *  folding in `throttleMs`. */
  intervalOf(id: string, throttleMs: number): number;
}

/**
 * Create a strictly-serialized throttle queue for one provider id.
 * Requests wait until the provider-wide last request is at least the
 * strictest declared interval old (including component-path requests recorded
 * through the same state).
 *
 * @param id - Provider id; the queue is shared per id across all callers.
 * @param throttleMs - Minimum interval between requests; the largest value
 *   declared for this id wins.
 * @param state - The clock and interval tables to read and write.
 */
const createThrottleQueue = (id: string, throttleMs: number, state: RateLimitState) => {
  // Declare the interval at construction: a queue created after a stricter
  // sibling still honours the stricter value from its first task on.
  state.intervalOf(id, throttleMs);
  const interval = () => state.intervalOf(id, throttleMs);
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    chain = chain.then(() => {
      const wait = Math.max(0, interval() - (state.now() - state.lastRequestAt(id)));
      return new Promise(r => setTimeout(r, wait));
    });
    const run = chain.then(() => {
      state.markRequest(id);
      return fn();
    });
    // Track settlement (not just the delay) so an in-flight request is never
    // overlapped by the next one — Nominatim's limit is a hard 1 request/s.
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
};

export { createThrottleQueue };
export type { RateLimitState };
