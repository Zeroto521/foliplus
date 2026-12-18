// core/geocode/runtime — the page-level geocode runtime: one cache, one
// throttle clock and one queue per provider identity.
//
// Scope is explicit here instead of being implied by "which bundle the module
// lives in": the shared common runtime is injected once per page (figure.header
// dedupes), so this runtime is page/Figure-scoped and every map in the page
// shares it. That is the decided contract (user ruling 2026-12-18, option A):
//   - the cache and the per-provider throttle queues are shared across maps;
//   - entries and queues are bucketed by provider identity
//     (`kind@normalizedBaseUrl`, GeocodeProvider.id), never by map;
//   - the strictest `throttle_ms` ever declared for an identity wins;
//   - `map.foliplus.geocodeProvider` only selects a map's default provider, it
//     is NOT isolation;
//   - there is no per-map cache/queue escape hatch. A test that needs
//     isolation constructs its own GeocodeRuntime.
//
// Privacy/quota: cache keys carry the provider identity and the locale, values
// carry WGS84 coordinates and the provider's raw display name; requests from
// every map on the page share one upstream quota (that is the point of the
// shared clock). The cache is bounded (500 entries, 24h TTL) so a long-lived
// page cannot grow it without bound.
import { type RateLimitState, createThrottleQueue } from "./rateLimit.js";
import type { GeocodeProvider } from "./type.js";
import { Cache } from "#platform/cache.js";

/** FIFO cache shared by both directions, bounded to bound memory. */
const GEO_CACHE_MAX = 500;
/** Entries expire after 24h so upstream result changes are not served stale. */
const GEO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The page-level geocode state. Injected as `rateLimit`'s clock/tables and
 * handed to every geocoder created against it; the default instance below is
 * what the public `foliplus.geocode` functions use.
 */
class GeocodeRuntime implements RateLimitState {
  /** Bidirectional answer cache (forward and reverse keys share it). */
  readonly cache = new Cache<string, string>(GEO_CACHE_MAX, GEO_TTL_MS);
  /** Per-identity strictly-serialized throttle queues (Nominatim 1 req/s). */
  private readonly queues = new Map<string, ReturnType<typeof createThrottleQueue>>();
  /** Provider-wide last-request timestamps (ms epoch), shared by the queue and
   *  the component suggestion window. */
  private readonly lastRequests = new Map<string, number>();
  /** Largest min-interval ever declared per provider id. */
  private readonly minIntervals = new Map<string, number>();
  private readonly clock: () => number;

  constructor(clock?: () => number) {
    // Resolve Date.now lazily: fake timers replace it after module load, and a
    // captured reference would keep reading the wall clock.
    this.clock = clock ?? (() => Date.now());
  }

  now(): number {
    return this.clock();
  }

  lastRequestAt(id: string): number {
    return this.lastRequests.get(id) ?? 0;
  }

  markRequest(id: string, at: number = this.now()): number {
    this.lastRequests.set(id, at);
    return at;
  }

  intervalOf(id: string, throttleMs: number): number {
    const next = Math.max(this.minIntervals.get(id) ?? 0, throttleMs);
    this.minIntervals.set(id, next);
    return next;
  }

  /** The one queue for a provider identity, created on first use. */
  queueOf(provider: GeocodeProvider): ReturnType<typeof createThrottleQueue> {
    let queue = this.queues.get(provider.id);
    if (!queue) {
      queue = createThrottleQueue(provider.id, provider.throttleMs, this);
      this.queues.set(provider.id, queue);
    }
    return queue;
  }

  /** Drop every cached answer and per-provider bucket. Production keeps the
   *  runtime for the page lifetime; tests and a host that tears its page state
   *  down call this so nothing outlives the page. A pending queued task keeps
   *  its own promise chain (it holds the closure, not the table entry). */
  dispose(): void {
    this.cache.clear();
    this.queues.clear();
    this.lastRequests.clear();
    this.minIntervals.clear();
  }
}

/** The one production runtime: page/Figure scope, shared by every map. */
const defaultGeocodeRuntime = new GeocodeRuntime();

/** Last recorded request time on the default runtime (component windows). */
const lastRequestAt = (id: string): number => defaultGeocodeRuntime.lastRequestAt(id);

/** Record a request on the default runtime (component windows share the
 *  geocoder's identity clock). */
const markRequest = (id: string, at?: number): number =>
  defaultGeocodeRuntime.markRequest(id, at);

export { GeocodeRuntime, defaultGeocodeRuntime, lastRequestAt, markRequest };
