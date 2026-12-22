// core/event/eventBus — lightweight publish/subscribe event bus.
// Per-map (attached via ensureEvents underneath map.foliplus). Components
// subscribe to semantic events (LAYER_SHOWN_CHANGED, MODE_CHANGE, ...) instead of
// wiring to raw Leaflet map events — decoupled, auto-unbindable, and testable.
//
// Reentrancy rule: a handler must not synchronously emit a terminal event
// (LAYER_SHOWN_CHANGED, LAYER_ITEM_*, EXPORT_FINISHED, ...). A terminal event is the
// operation's last step; emitting one from inside a handler re-enters the bus
// while the outer delivery is still walking its listener snapshot, and the
// supersede/generation machinery only softens that — it does not make it
// legal. Queue later work through SettledOperation (which publishes after the
// local commit), or use a notification event (see EVENT_POLICY in ./const.js —
// MODE_CHANGE, EXPORT_STARTED, CONTROL_OVERLAY_CLEAR, CONTROL_ATTACHED,
// LAYER_VIEW_CHANGED, LAYER_FILTER_CHANGED), which is defined to sit
// inside a producer's transaction.
// A dispatch nested more than three deep is a symptom and is logged once.
import {
  EVENT_POLICY,
  EVENT_POLICY_KIND,
  type EventPolicy,
  isVoidEvent,
} from "./const.js";
import { type ClaimOutcome, type ClaimOwner, createProducer } from "./producer.js";
import type { EventMeta, EventOrigin, EventPayloadMap } from "./type.js";
import { ensureOwnerApi, provideOwnerCapability } from "#core/controlIdentity.js";
import { mountMapApi } from "#core/mapApi.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("EventBus");

/** A subscriber. Receives the payload first (the contract every in-tree
 *  emit passes) and the delivery metadata second — `meta.origin` answers
 *  "who initiated this change" when the producer declared one. A handler that
 *  only reads the payload ignores `meta` and keeps working unchanged. */
type EventHandler = (payload?: unknown, meta?: EventMeta) => void;

/** Who owns a subscription. Internal (the control that owns the event) always
 *  runs before external observers, regardless of subscription order — a
 *  third party that subscribes early can never read half-cleared state before
 *  the owner has handled the event. */
type ListenerPhase = "internal" | "external";

/** What a settled delivery observed: the value a handler threw. The wrapper
 *  exists because `undefined` is a legal thrown value — `undefined` from the
 *  dispatch means "nothing was thrown", not "a handler threw undefined". */
type DispatchFailure = { readonly error: unknown };

type Listener = { fn: EventHandler; phase: ListenerPhase };

/** The public read-only subscription façade mounted as `map.foliplus.events`.
 *  It exposes subscribing/removing and diagnostics only: `emit*`, `publish`,
 *  `consumeByPolicy` and `clear` stay on the internal EventBus returned by
 *  `ensureEvents(map)`. Producers (first-party included) use that internal
 *  handle; third-party code subscribes here and never writes the bus. The
 *  owner-only `phase` argument stays on the internal EventBus.on: an observer
 *  cannot take the owner slot. */
interface EventSubscriptionAPI {
  on<K extends keyof EventPayloadMap>(
    event: K,
    handler: (payload: EventPayloadMap[K]) => void,
  ): () => void;
  on(event: string, handler: EventHandler): () => void;
  off: (event: string, handler: EventHandler) => boolean;
  hasListeners(event: string): boolean;
  readonly revision: number;
  readonly eventCount: number;
  readonly listenerCount: number;
}

/** One event's record: the declared policy rides next to the listeners, so the
 *  exception contract cannot be chosen at a call site (see publish /
 *  SettledOperation). The snapshot caches the ordered listener list and is
 *  invalidated on subscribe/unsubscribe, so a delivery never copies per emit;
 *  inFlight holds the supersede tokens for in-progress deliveries of this
 *  event. */
interface EventEntry {
  policy: EventPolicy;
  listeners: Listener[];
  snapshot: Listener[] | null;
  inFlight: Map<string, object>;
}

const DEFAULT_POLICY: EventPolicy = { kind: EVENT_POLICY_KIND.TERMINAL };

/** Static policy of a known event. Unknown third-party strings default to
 *  terminal here; the producer's `declarePolicy` overrides that for a declared
 *  custom channel. */
const staticPolicyOf = (event: string): EventPolicy =>
  (EVENT_POLICY as Record<string, EventPolicy>)[event] ?? DEFAULT_POLICY;

class EventBus {
  private entries = new Map<string, EventEntry>();
  /** Policies declared at runtime: custom channels (notification) and
   *  component-owned events (claimed with their declared policy). Kept beside
   *  the core table so one lookup answers both. */
  private readonly declaredPolicies = new Map<string, EventPolicy>();
  /** Component-owned event claims, keyed by event value. One owner per event
   *  per map, bound to the owner's namespace as well as its runtime id;
   *  `refs` counts that owner's mounted producers. */
  private readonly eventClaims = new Map<
    string,
    { owner: ClaimOwner; refs: number; policy: EventPolicy }
  >();

  /** The owning map, when the bus is attached per-map. Used for the optional
   *  per-map diagnostic hook (map.foliplus.onError) and kept optional so the
   *  bus is still constructible in isolation. */
  constructor(private readonly map?: L.Map | null) {}

  /** Number of events with at least one listener (diagnostics/tests). */
  get eventCount(): number {
    return this.entries.size;
  }

  /** Total listeners across every event (diagnostics/tests; complement to
   *  eventCount, which counts events with listeners — listenerCount exposes a
   *  listener leak even when every event keeps at least one). */
  get listenerCount(): number {
    let n = 0;
    for (const e of this.entries.values()) n += e.listeners.length;
    return n;
  }

  /** Current delivery revision — the stamp the next delivery will carry.
   *  Subscribers normally read it from `meta.revision`; this getter exists for
   *  diagnostics/tests and for comparing an applied batch with what is pending. */
  /** Whether an event currently has at least one listener. Producers use this
   *  to skip building a payload for a channel nobody watches. */
  hasListeners(event: string): boolean {
    return (this.entries.get(event)?.listeners.length ?? 0) > 0;
  }

  get revision(): number {
    return this.revisionCounter;
  }

  private entry(event: string): EventEntry {
    let e = this.entries.get(event);
    if (!e) {
      e = {
        policy: this.policyOf(event),
        listeners: [],
        snapshot: null,
        inFlight: new Map(),
      };
      this.entries.set(event, e);
    }
    return e;
  }

  private entryPolicy(event: string): EventPolicy {
    return this.entries.get(event)?.policy ?? this.policyOf(event);
  }

  /** The one policy lookup: a runtime declaration wins over the static
   *  vocabulary, and an unknown name stays terminal. */
  private policyOf(event: string): EventPolicy {
    return this.declaredPolicies.get(event) ?? staticPolicyOf(event);
  }

  /** Declare a non-core event's policy. The producer only calls this for
   *  custom channels and owner claims; core events keep the static table. */
  declarePolicy(event: string, policy: EventPolicy): void {
    this.declaredPolicies.set(event, policy);
    const entry = this.entries.get(event);
    if (entry) entry.policy = policy;
  }

  /** Claim one component-owned event for an owner. The same owner (namespace
   *  and id) increments its refcount for multi-instance mounts; another owner
   *  is refused with the holder named. */
  claimEvent(event: string, policy: EventPolicy, owner: ClaimOwner): ClaimOutcome {
    const existing = this.eventClaims.get(event);
    if (existing) {
      if (
        existing.owner.ownerId !== owner.ownerId ||
        existing.owner.namespace !== owner.namespace
      ) {
        return { ok: false, holder: existing.owner };
      }
      existing.refs += 1;
      return { ok: true };
    }
    this.eventClaims.set(event, {
      owner: Object.freeze({ ownerId: owner.ownerId, namespace: owner.namespace }),
      refs: 1,
      policy,
    });
    this.declarePolicy(event, policy);
    return { ok: true };
  }

  /** Drop one owner's claim; the last reference removes the dynamic policy.
   *  A release from another namespace is a no-op, never someone else's drop. */
  unclaimEvent(event: string, owner: ClaimOwner): void {
    const existing = this.eventClaims.get(event);
    if (!existing) return;
    if (
      existing.owner.ownerId !== owner.ownerId ||
      existing.owner.namespace !== owner.namespace
    ) {
      return;
    }
    existing.refs -= 1;
    if (existing.refs > 0) return;
    this.eventClaims.delete(event);
    this.declaredPolicies.delete(event);
    const entry = this.entries.get(event);
    if (entry) entry.policy = staticPolicyOf(event);
  }

  /** Fail-fast emit must never carry a notification event: publishing one
   *  through `emit` would give the event the opposite contract to its
   *  declared policy. Producers use `publish` / `SettledOperation`. */
  private assertPublishable(event: string): void {
    if (this.entryPolicy(event).kind === EVENT_POLICY_KIND.NOTIFICATION) {
      throw new Error(
        log.msg(
          `notification event "${event}" must be published (publish / SettledOperation), not fail-fast emit`,
        ),
      );
    }
  }

  /** Subscribe to a known event (typed payload).
   *
   *  The payload type is our *contract* — every in-tree emit passes it, so the
   *  handler can rely on a defined value. Callers outside the type system (a
   *  third-party script firing a bare `emit(event)`) are not covered by the
   *  contract, and a handler may defensively null-check the payload for that
   *  case (see the LAYER_SHOWN_CHANGED / LAYER_MEMBERSHIP_CHANGED guards in
   *  LayerControl/HeatmapControl).
   *
   *  `phase` defaults to "external" (observer). Pass "internal" for the owner
   *  that must process the event before anyone else observes it. */
  on<K extends keyof EventPayloadMap>(
    event: K,
    handler: (payload: EventPayloadMap[K]) => void,
    phase?: ListenerPhase,
  ): () => void;
  /** Subscribe to any event (generic fallback). */
  on(event: string, handler: EventHandler, phase?: ListenerPhase): () => void;
  on(
    event: string,
    handler: EventHandler,
    phase: ListenerPhase = "external",
  ): () => void {
    const e = this.entry(event);
    // Duplicate registrations collapse to one (the previous Set semantics). A
    // repeat `on` with a different phase upgrades the existing registration,
    // so an owner handler re-registered as "internal" is never left behind an
    // observer.
    //
    // `findIndex` is deliberately a linear scan: one event's listener list is a
    // handful of closures, and a parallel index map would be a second structure
    // to keep consistent on every on/off for no measurable gain.
    const existing = e.listeners.findIndex(l => l.fn === handler);
    if (existing >= 0) {
      if (e.listeners[existing].phase !== phase) {
        e.listeners.splice(existing, 1);
        this.insertListener(e, { fn: handler, phase });
      }
      e.snapshot = null;
      return () => this.off(event, handler);
    }
    this.insertListener(e, { fn: handler, phase });
    e.snapshot = null;
    return () => this.off(event, handler);
  }

  /** Insert a listener keeping the internal-prefix invariant: internal
   *  listeners stay ahead of external ones, stable within phase. */
  private insertListener(e: EventEntry, listener: Listener): void {
    if (listener.phase === "internal") {
      let idx = 0;
      while (idx < e.listeners.length && e.listeners[idx].phase === "internal") idx++;
      e.listeners.splice(idx, 0, listener);
    } else {
      e.listeners.push(listener);
    }
  }

  /** Remove a specific handler for a known event (typed payload). */
  off<K extends keyof EventPayloadMap>(
    event: K,
    handler: (payload: EventPayloadMap[K]) => void,
  ): boolean;
  /** Remove a specific handler for any event (generic fallback). */
  off(event: string, handler: EventHandler): boolean;
  off(event: string, handler: EventHandler): boolean {
    const e = this.entries.get(event);
    if (!e) return false;
    const idx = e.listeners.findIndex(l => l.fn === handler);
    if (idx < 0) return false;
    e.listeners.splice(idx, 1);
    e.snapshot = null;
    if (e.listeners.length === 0) this.entries.delete(event);
    return true;
  }

  /** Low-level delivery. `mode` decides whether a throwing handler stops the
   *  round (failfast) or is collected (collect). Policy is NOT consulted here:
   *  `publish` and `SettledOperation` resolve collected failures by the
   *  event's declared policy, so a caller cannot pick a different contract at
   *  a call site. Superseding: a newer round takes the in-flight token and the
   *  older round stops at the reentry point; the token is released in a
   *  finally so a throw cannot strand it. */
  private dispatch(
    event: string,
    payload: unknown[],
    mode: "failfast" | "collect",
    supersedeKey?: string,
    origin?: EventOrigin,
  ): DispatchFailure | undefined {
    const e = this.entries.get(event);
    // An entry exists only while it holds a listener (`off` deletes it at
    // zero), so no entry means no delivery: an unwatched channel costs no
    // revision bump and no snapshot copy.
    if (!e) return undefined;
    const revision = ++this.revisionCounter;
    const meta: EventMeta = origin === undefined ? { revision } : { revision, origin };
    e.snapshot ??= [...e.listeners];
    const snapshot = e.snapshot;
    const generation = this.generation;
    this.depth++;
    // Symptom signal, not an error: a legitimate notification emitted inside a
    // producer's transaction can cross this depth too. It is logged once per
    // bus so the shape is visible without flooding the console.
    if (this.depth > 3 && !this.reentryWarned) {
      this.reentryWarned = true;
      log.warn(
        "dispatch nested more than 3 deep — a handler is synchronously emitting inside a handler; see the reentrancy rule in the EventBus header",
      );
    }
    const token = supersedeKey === undefined ? undefined : {};
    // Only read when the token is set (which implies the key is present).
    const key = supersedeKey as string;
    if (token !== undefined) e.inFlight.set(key, token);
    let failure: DispatchFailure | undefined;
    try {
      for (const listener of snapshot) {
        if (this.generation !== generation) break;
        if (token !== undefined && e.inFlight.get(key) !== token) break;
        try {
          // Payload first, meta second. The payload is the contract; a
          // handler that only reads it ignores meta and keeps working.
          listener.fn(payload[0] ?? undefined, meta);
        } catch (error) {
          if (mode === "failfast") throw error;
          failure ??= { error };
        }
      }
    } finally {
      this.depth--;
      if (token !== undefined && e.inFlight.get(key) === token) {
        e.inFlight.delete(key);
      }
    }
    return failure;
  }

  /** Resolve the trailing origin argument the way every emit/publish variant
   *  must: a void event takes args[0] as its origin (no payload slot), a
   *  payload event takes the trailing args[1]. Shared so the five variants
   *  cannot drift apart. */
  private resolveOrigin(event: string, args: unknown[]): EventOrigin | undefined {
    return isVoidEvent(event)
      ? (args[0] as EventOrigin | undefined)
      : args.length > 1
        ? (args[1] as EventOrigin | undefined)
        : undefined;
  }

  /** Emit an event. A known event (in `EventPayloadMap`) requires its payload
   *  when the payload is non-void — the conditional rest tuple makes an
   *  omitted payload a type error at the emit site, which is the load-bearing
   *  contract: every in-tree emit of a data-bearing event passes its payload
   *  so subscribers can rely on a defined value. A void-payload event takes
   *  no argument. Unknown events (a third-party string not in the map) match
   *  the `unknown[]` branch and take any arguments.
   *
   *  Delivery is a bare loop over the handlers, in subscription order. A
   *  handler that throws propagates to the emitter immediately and the
   *  handlers behind it in this round do not run. Components publish as the
   *  *last* step of an operation precisely so this is observable but safe: the
   *  state the operation wrote is committed either way, and a retry after
   *  catching the error converges. State broadcasts to independent consumers
   *  use {@link publish} (one event) or {@link SettledOperation} (a lifecycle
   *  operation); the projection channel uses {@link emitSupersedingSettled}.
   *  Plain `emit` stays for commands with a single interested party, where
   *  stopping on the first error is useful. Notification events (MODE_CHANGE,
   *  EXPORT_STARTED, CONTROL_OVERLAY_CLEAR, CONTROL_ATTACHED) must be published, not
   *  emitted — `emit` rejects them so a producer cannot give an event the
   *  opposite contract to its declared policy. */
  emit<K extends string>(
    event: K,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): void;
  emit(event: string, ...args: unknown[]): void {
    this.assertPublishable(event);
    const payload = isVoidEvent(event) ? [] : args.length > 0 ? [args[0]] : [];
    const origin = this.resolveOrigin(event, args);
    this.dispatch(event, payload, "failfast", undefined, origin);
  }

  /** Emit an event whose payload is one layer's current state, superseding any
   *  in-flight delivery of the same (event, id). A synchronous rewrite inside a
   *  handler — a subscriber correcting its own table, another control bouncing
   *  the value back — emits a newer payload for the same id while the older
   *  delivery is still walking its handlers. Without this, the handlers behind
   *  the reentry point would receive the superseded value *after* the fresh
   *  one: final state correct, last payload stale. With it, the older delivery
   *  stops at the reentry point and only the newest write reaches the rest.
   *
   *  The payload itself stays a plain snapshot — a handler that stores it and
   *  reads later sees the value as of this emit, not whatever came after.
   *  `supersedeKey` is the layer id; tokens are keyed per event entry, so a
   *  CHANGE can never abort an INTENT for the same layer. */
  emitSuperseding<K extends string>(
    event: K,
    supersedeKey: string,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): void;
  emitSuperseding(event: string, supersedeKey: string, ...args: unknown[]): void {
    this.assertPublishable(event);
    const payload = isVoidEvent(event) ? [] : args.length > 0 ? [args[0]] : [];
    const origin = this.resolveOrigin(event, args);
    this.dispatch(event, payload, "failfast", supersedeKey, origin);
  }

  /** Emit without letting a throwing handler cut the delivery short.
   *
   *  The settled-dispatch variant for a *lifecycle or command signal*: every
   *  still-current handler is attempted in subscription order, the first
   *  failure is returned, and the call never throws. Callers that own a wider
   *  operation (a register that also changes LAYER_MEMBERSHIP_CHANGED, a delete that also
   *  emits LAYER_RETIRED) collect these through {@link SettledOperation} and
   *  raise once after the whole fan-out. A `clear()` during delivery stops the
   *  remaining handlers. The failure is a wrapper, not the thrown value, for
   *  the same reason as {@link emitSupersedingSettled}: `throw undefined` is
   *  legal and must not read as "nothing failed". */
  emitSettled<K extends string>(
    event: K,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): DispatchFailure | undefined;
  emitSettled(event: string, ...args: unknown[]): DispatchFailure | undefined {
    const payload = isVoidEvent(event) ? [] : args.length > 0 ? [args[0]] : [];
    const origin = this.resolveOrigin(event, args);
    return this.dispatch(event, payload, "collect", undefined, origin);
  }

  /** Emit without letting a throwing handler cut the delivery short.
   *
   *  The settled-dispatch variant for *state broadcasts*: one layer's
   *  visibility is announced to any number of independent consumers, and none
   *  of them owns the others. Every still-current handler is attempted; the
   *  first failure is kept and returned. Superseding works exactly as in
   *  {@link emitSuperseding}; a failure this round already observed is still
   *  returned. `clear()` during delivery takes the token with it, so the
   *  remaining handlers are not attempted either. */
  emitSupersedingSettled<K extends string>(
    event: K,
    supersedeKey: string,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): DispatchFailure | undefined;
  emitSupersedingSettled(
    event: string,
    supersedeKey: string,
    ...args: unknown[]
  ): DispatchFailure | undefined {
    const payload = isVoidEvent(event) ? [] : args.length > 0 ? [args[0]] : [];
    const origin = this.resolveOrigin(event, args);
    return this.dispatch(event, payload, "collect", supersedeKey, origin);
  }

  /** Publish one broadcast and resolve the first failure by the event's
   *  declared policy: notification failures are logged and reported to the
   *  per-map `onError` hook; terminal failures are raised once the fan-out
   *  is done. */
  publish<K extends string>(
    event: K,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): void;
  publish(event: string, ...args: unknown[]): void {
    const payload = isVoidEvent(event) ? [] : args.length > 0 ? [args[0]] : [];
    const origin = this.resolveOrigin(event, args);
    const failure = this.dispatch(event, payload, "collect", undefined, origin);
    if (failure) this.resolveByPolicy(event, failure);
  }

  /** Resolve a collected failure by the event's policy and return the failure
   *  a terminal event keeps (a SettledOperation raises it after its own
   *  fan-out). Notification failures are consumed here: logged, reported to
   *  the per-map hook, and not raised. */
  consumeByPolicy(
    event: string,
    failure: DispatchFailure | undefined,
  ): DispatchFailure | undefined {
    if (!failure) return undefined;
    if (this.entryPolicy(event).kind === EVENT_POLICY_KIND.NOTIFICATION) {
      this.reportConsumerFailure(event, failure.error);
      return undefined;
    }
    return failure;
  }

  private resolveByPolicy(event: string, failure: DispatchFailure): void {
    const kept = this.consumeByPolicy(event, failure);
    if (kept) throw kept.error;
  }

  /** Record a notification consumer failure: diagnostic log plus the optional
   *  per-map `onError` hook, so a host can observe a broken subscriber
   *  instead of grepping the console. The hook itself must never take the bus
   *  down. */
  private reportConsumerFailure(event: string, error: unknown): void {
    log.warn(`consumer failure on ${event} — recorded, not raised:`, error);
    try {
      this.map?.foliplus?.onError?.(event, error);
    } catch {
      // A broken diagnostic hook is worse than none.
    }
  }

  /** Bumped by `clear()`: settled deliveries snapshot it and stop when it
   *  changes, so a torn-down bus cannot keep feeding a delivery that was
   *  already in flight. */
  private generation = 0;

  /** Monotonic delivery counter stamped into `meta.revision`. Bumped only by a
   *  dispatch that has at least one listener — see the getter above. */
  private revisionCounter = 0;

  /** Nested-delivery depth (see the reentrancy rule in the header), warned once
   *  per bus so a broken handler cannot flood the console. */
  private depth = 0;
  private reentryWarned = false;

  /** Drop every listener and in-flight token. Called by ensureEvents on map
   *  unload — a removed map cannot keep feeding deliveries, and the destroyed
   *  controls' closures are released with it. Also stops an in-flight settled
   *  round via the generation bump. */
  clear(): void {
    this.entries.clear();
    this.declaredPolicies.clear();
    this.eventClaims.clear();
    this.generation++;
  }
}

/** One operation's settled fan-out. Queue every event the operation owes, do
 *  the local mutation in between, then `throwIfFailed()` once at the end — so
 *  a throwing consumer cannot cut off the later events or the local commit.
 *
 *  This is the event-bus counterpart of `#platform/finalize.js`: a teardown runs
 *  `finalize` (no policy — every step must run), an event fan-out uses this
 *  class (each failure resolved by the event's declared policy). Both keep the
 *  first failure and raise it once at the boundary; do not re-derive a third
 *  variant.
 *
 *  Every queued event resolves its failure by the event's declared policy:
 *  notification events (MODE_CHANGE, EXPORT_STARTED, CONTROL_OVERLAY_CLEAR,
 *  CONTROL_ATTACHED) are logged and reported, never raised, even when this
 *  operation is what publishes them — the operation cannot choose a stricter
 *  contract than the event declared. Terminal events keep the first failure
 *  and `throwIfFailed` raises it once the whole fan-out is done. */
class SettledOperation {
  private failure: DispatchFailure | undefined;

  constructor(private readonly bus: EventBus) {}

  emit<K extends string>(
    event: K,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): this;
  emit(event: string, ...args: unknown[]): this {
    // Dispatch first, then keep the first failure: `??=` on the call would
    // skip every event queued after the first failure, which is the very
    // truncation this operation exists to prevent.
    const observed = this.bus.emitSettled(event, ...args);
    this.failure ??= this.bus.consumeByPolicy(event, observed);
    return this;
  }

  emitSuperseding<K extends string>(
    event: K,
    supersedeKey: string,
    ...args: K extends keyof EventPayloadMap
      ? EventPayloadMap[K] extends void
        ? [origin?: EventOrigin]
        : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
      : [unknown?, origin?: EventOrigin]
  ): this;
  emitSuperseding(event: string, supersedeKey: string, ...args: unknown[]): this {
    const observed = this.bus.emitSupersedingSettled(event, supersedeKey, ...args);
    this.failure ??= this.bus.consumeByPolicy(event, observed);
    return this;
  }

  /** Fold in a failure a different dispatcher already observed (a projection
   *  batch, for example) so the operation owns the whole error boundary.
   *  Without an event the failure is kept unconditionally — the projection
   *  CHANGE/INTENT this absorbs are terminal. Pass the event to resolve it by
   *  the event's declared policy instead (a notification failure is consumed). */
  absorb(failure: DispatchFailure | undefined, event?: string): this {
    this.failure ??=
      event === undefined ? failure : this.bus.consumeByPolicy(event, failure);
    return this;
  }

  /** Whether a terminal failure is already recorded. A caller that owes a
   *  commit or an announcement gated on the operation's success asks this
   *  before it publishes again: once a failure is recorded the operation is
   *  heading for its rollback, and a further broadcast would announce a state
   *  that is about to be undone (the ghost-change shape). */
  hasFailure(): boolean {
    return this.failure !== undefined;
  }

  /** Raise the first terminal failure the operation observed, if any. */
  throwIfFailed(): void {
    if (this.failure) throw this.failure.error;
  }
}

/** Publish one settled broadcast, then resolve the first consumer failure by
 *  the event's declared policy (see EVENT_POLICY in ./const.js). This is the
 *  one-event counterpart of {@link SettledOperation}. Equivalent to
 *  `bus.publish`; the facade exists so callers that only hold the bus import
 *  one symbol instead of the method. */
const publish = <K extends string>(
  bus: EventBus,
  event: K,
  ...args: K extends keyof EventPayloadMap
    ? EventPayloadMap[K] extends void
      ? [origin?: EventOrigin]
      : [NonNullable<EventPayloadMap[K]>, origin?: EventOrigin]
    : [unknown?, origin?: EventOrigin]
): void => {
  bus.publish(event, ...args);
};

// ── Per-map instance ─────────────────────────────────────────────────────

// Per-map instance storage (WeakMap so destroyed maps are GC'd) — mirrors the
// per-map hint-management pattern.
const instances = new WeakMap<L.Map, EventBus>();

/** Build the frozen public read-only façade over the internal bus. */
const subscriptionFaceOf = (bus: EventBus): EventSubscriptionAPI => {
  const on = ((event: string, handler: EventHandler): (() => void) =>
    bus.on(event, handler)) as EventSubscriptionAPI["on"];
  return Object.freeze({
    on,
    off: (event: string, handler: EventHandler) => bus.off(event, handler),
    hasListeners: (event: string) => bus.hasListeners(event),
    get revision() {
      return bus.revision;
    },
    get eventCount() {
      return bus.eventCount;
    },
    get listenerCount() {
      return bus.listenerCount;
    },
  });
};

/** Ensure `map.foliplus.events` has a per-map EventBus. Idempotent. */
const ensureEvents = (map: L.Map): EventBus => {
  const existing = instances.get(map);
  if (existing) return existing;
  const bus = new EventBus(map);
  instances.set(map, bus);
  ensureOwnerApi(map);
  mountMapApi(map, "events", subscriptionFaceOf(bus));
  provideOwnerCapability(map, "events", context =>
    createProducer(
      {
        emit: (event, payload, origin) => {
          if (payload === undefined && isVoidEvent(event)) bus.publish(event, origin);
          else bus.publish(event, payload, origin);
        },
        declarePolicy: (event, policy) => bus.declarePolicy(event, policy),
        claimEvent: (event, policy, owner) => bus.claimEvent(event, policy, owner),
        unclaimEvent: (event, owner) => bus.unclaimEvent(event, owner),
      },
      context,
    ),
  );
  // A removed map cannot keep feeding deliveries: drop listeners and tokens on
  // unload, and release the closures the destroyed controls held. This is the
  // production path that makes the generation/clear teardown real instead of
  // test-only. Bare stub maps (tests, light embeds) may not expose `on`.
  if (typeof map.on === "function") {
    // listener-exempt: the bus teardown is the map's own unload hook — it lives
    // exactly as long as the map and is dropped with it.
    map.on("unload", () => bus.clear());
  }
  return bus;
};

export { EventBus, SettledOperation, ensureEvents, publish };
export type { DispatchFailure, EventHandler, EventSubscriptionAPI, ListenerPhase };
