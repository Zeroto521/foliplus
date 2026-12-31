// core/event/const — semantic event names.
// Components subscribe/emit via `map.foliplus.events` instead of raw Leaflet
// map events, so unrelated map activity does not trigger work.
// The payload shapes these names carry live in ./type.ts.
//
// The payload map is the source of truth for the void/payload split: the
// runtime flags at the bottom are checked against it by the compiler, so a
// payload cannot be declared void without the runtime mirror moving too.
import type { EventPayloadMap } from "./type.js";

// ── Event name dictionary (unified <namespace>:<component>:<action> naming) ──
const EVENTS = {
  /** The effective shown face of a registered layer changed: the carrier
   *  (Leaflet map membership or the canvas HIDDEN class) landed a write after
   *  intent and policy were resolved. Carries the layer's id and kind so
   *  subscribers never re-query the registry. The user's own choice is a
   *  separate channel; see LAYER_VISIBILITY_INTENT_CHANGED. */
  LAYER_SHOWN_CHANGED: "foliplus:layer:shown-changed",
  /** A layer joined, left or re-attached to the registry/map set:
   *  registration, unregistration and late re-attachment. A reorder is not a
   *  membership change (it keeps the LAYER_VIEW_CHANGED order hint). Carries
   *  the layer's id and kind. */
  LAYER_MEMBERSHIP_CHANGED: "foliplus:layer:membership-changed",
  /** The user's own visibility choice changed (`intent.isVisible`),
   *  independent of whether the layer's effective map-membership also
   *  changed. Policy (zoom range, focus) may gate the effective flip, so
   *  a user who checks a box while the layer sits outside its zoom range
   *  fires this event without a LAYER_SHOWN_CHANGED — subscribers that mirror
   *  the user's intent in their own UI (checkboxes, sliders, controls)
   *  ride this channel, not LAYER_SHOWN_CHANGED. Fires from the commit's
   *  intent diff, so every write path (API, panel checkbox, bulk toggle)
   *  reaches the bus through one point.
   *
   *  Extensibility rule for future per-dimension intent events (opacity,
   *  zoom range, style): a new public event must follow this same shape
   *  — independent intent channel, semantic separation from the map events,
   *  emit only when the user's stored choice actually moved. */
  LAYER_VISIBILITY_INTENT_CHANGED: "foliplus:layer:visibility-intent-changed",
  /** A layer left the registry through the generic teardown
   *  (`unregisterLayer`): the id is gone from the registry but stays
   *  registerable — nothing about a teardown says the user's stored state is
   *  unwanted, so a component that empties itself re-registers cleanly. This
   *  is emitted by *every* unregister path, including a component's own
   *  empty-data self-unregister, so it must never be read as "the user
   *  deleted this". */
  LAYER_RETIRED: "foliplus:layer:retired",
  /** The user deleted a component-owned layer from the panel. Emitted only
   *  by `deleteLayer` for layers that own `styleApply` — the id is not
   *  retired and the component owns the data wipe (Measure `clearAll`,
   *  Heatmap reset). Component-owned deletes never emit LAYER_RETIRED, and
   *  user-added layer deletes never emit this: the two channels are disjoint
   *  per deletion path. */
  LAYER_DELETED: "foliplus:layer:deleted",
  /** A component's active mode changed (measurement start/stop, search mode switch). */
  MODE_CHANGED: "foliplus:mode:changed",
  /** Export process started (crop locked / download initiated). */
  EXPORT_STARTED: "foliplus:export:started",
  /** Export completed (success / failure / abort). */
  EXPORT_FINISHED: "foliplus:export:finished",
  /** A layer's content changed (features/fields/geometry); all layer-scope
   *  derived caches are invalidated by the single notifyDataChanged funnel. */
  LAYER_CONTENT_CHANGED: "foliplus:layer:content-changed",
  /** A layer's style value changed — subscribers pull the fresh value from
   *  the layer's styleProvider (the event carries the id, never the value). */
  LAYER_STYLE_CHANGED: "foliplus:layer:style-changed",
  /** A control finished attaching to the map (onAdd complete). Lets
   *  LayerControl run its init pass from a ready signal instead of a timer. */
  CONTROL_ATTACHED: "foliplus:control:attached",
  /** The public layer view moved. Versioned notification: payload carries the
   *  one version allocated at the resolve exit plus bounded category+key hints.
   *  Subscribers still read the full view from LayerApi.view(). All panel row,
   *  role, order, capability and basemap projections collapse into this one
   *  channel; there is deliberately no compatibility or internal twin. */
  LAYER_VIEW_CHANGED: "foliplus:layer:view-changed",
  /** A floating overlay is being opened — every peer overlay (menu, attrs,
   *  style, rename, focus, and Leaflet's popups) tears itself down. Each
   *  peer subscribes to this and decides for itself whether to close and
   *  how: the menu returns focus to its row, the panels don't, rename
   *  commits rather than cancels. Payload-less signal — subscribers decide
   *  their own teardown shape; map teardown does not route through this
   *  channel (unbindEvents calls the close functions directly so a
   *  third-party `off` cannot leave a panel open). */
  CONTROL_OVERLAY_CLEAR: "foliplus:control:overlay-clear",
  /** Component-internal filter signal: the filter's owner (the
   *  component that declared `filterProvider` / `filterSetter` — Heatmap
   *  today) applied a filter write from the LayerControl panel and has
   *  already re-rendered when this publishes. Observers pull the fresh
   *  model through the same `filterProvider`; the payload is id-only, a
   *  signal rather than a data pipe. This is *not* a public intent
   *  event — the public intent channel (LAYER_VISIBILITY_INTENT_CHANGED) carries
   *  `{visible}` and stays untouched until the full
   *  four-step protocol (LayerOverride / INTENT / LIVE / PARSE_OVERRIDE)
   *  for `filter` as its own dimension. Notification: the owner's local
   *  convergence (state + render) must never be interrupted by an
   *  observer's failure. */
  LAYER_FILTER_CHANGED: "foliplus:layer:filter-changed",
} as const;

/** One event's publish policy — the exception contract is declared on the
 *  event, not chosen at each call site.
 *
 *  - `terminal`: the event is the operation's last step (a registration or
 *    retirement close, EXPORT_FINISHED). Every listener runs; the first failure
 *    is raised to the producer once the fan-out is done.
 *  - `notification`: the event sits *inside* a producer's transaction (a
 *    mode switch, an overlay teardown, a control attach). Every listener
 *    still runs, but a consumer failure is recorded to the diagnostic log
 *    instead of being thrown — an observer must not be able to interrupt the
 *    producer's remaining local work. */
/** One event's declared exception contract, resolved once and stored with the
 *  event's listeners (see EventEntry in eventBus.ts) — so a dispatcher cannot
 *  choose a different contract at a call site. */
/** One event's publish-policy kind — the discriminator behind
 *  {@link EventPolicy}. Owned here so the vocabulary and the type are one
 *  definition: a dispatch site cannot spell a kind the policy table never
 *  declared. */
const EVENT_POLICY_KIND = {
  TERMINAL: "terminal",
  NOTIFICATION: "notification",
} as const;
type EventPolicyKind = (typeof EVENT_POLICY_KIND)[keyof typeof EVENT_POLICY_KIND];

type EventPolicy = { kind: EventPolicyKind };

type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** Static policy for the core-owned events. Component-owned events
 *  (`EXPORT_STARTED`, `EXPORT_FINISHED`, `CONTROL_OVERLAY_CLEAR`) are claimed and
 *  declared by their owner, so this table deliberately has no entry for them:
 *  a core-only invariant and an owner claim cannot both be the policy source. */
const EVENT_POLICY = {
  [EVENTS.MODE_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.CONTROL_ATTACHED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_SHOWN_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_MEMBERSHIP_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_VISIBILITY_INTENT_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_RETIRED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_DELETED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_CONTENT_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_STYLE_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_VIEW_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_FILTER_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
} satisfies Partial<Record<EventName, EventPolicy>>;

/** Static policy of a core-owned event, or undefined for an unknown name.
 *  Own-key read: the table is a plain object, so `constructor`/`__proto__`
 *  would otherwise resolve to Object.prototype members that are not policies.
 *  One predicate for every lookup site, so the guard cannot drift apart. */
const coreEventPolicy = (event: string): EventPolicy | undefined =>
  Object.hasOwn(EVENT_POLICY, event)
    ? (EVENT_POLICY as Record<string, EventPolicy>)[event]
    : undefined;

/** The `void` arms of EventPayloadMap, derived from the type map itself so the
 *  two can never drift: every void entry must appear in the flags object below
 *  and no payload event may (a missing key fails the `satisfies` check with
 *  "property is missing"; an extra one fails its excess-property check).
 *
 *  Destructive check: delete one flag and `npm run typecheck` goes red before
 *  any test runs — the guard is the compiler, not a runtime assertion that
 *  could be skipped.
 *
 *  The runtime set matters because `resolveOrigin` splits `(payload, origin)`
 *  by this classification: a payload the type map calls void that the runtime
 *  set does not would make every emitter's origin arrive as a payload. */
type VoidEventName = {
  [K in keyof EventPayloadMap]: EventPayloadMap[K] extends void ? K : never;
}[keyof EventPayloadMap];

const VOID_EVENT_FLAGS = {
  [EVENTS.CONTROL_OVERLAY_CLEAR]: true,
} satisfies Record<VoidEventName, true>;

/** Compile-time closure of the event dictionary and the payload map: every
 *  EVENTS member has an arm, and the map declares no key EVENTS does not name.
 *  The bus only constrains `K extends keyof EventPayloadMap`, so without this an
 *  event added to EVENTS would compile with no payload arm. The runtime mirror
 *  is test/js/guard/event-payload-contract; this assertion makes the same
 *  mismatch a type error at the source. */
const EVERY_EVENT_HAS_PAYLOAD: Exclude<EventName, keyof EventPayloadMap> extends never
  ? true
  : never = true;
const EVERY_PAYLOAD_IS_AN_EVENT: Exclude<keyof EventPayloadMap, EventName> extends never
  ? true
  : never = true;
void EVERY_EVENT_HAS_PAYLOAD;
void EVERY_PAYLOAD_IS_AN_EVENT;

const VOID_EVENTS: ReadonlySet<string> = new Set(Object.keys(VOID_EVENT_FLAGS));

/** Whether an event's payload contract is void. */
const isVoidEvent = (event: string): boolean => VOID_EVENTS.has(event);

/** Who initiated a semantic event. The union in ./type.ts is derived from
 *  these values, so a publish site cannot introduce a new kind/via spelling. */
const ORIGIN_KIND = {
  INTENT: "intent",
  PROGRAMMATIC: "programmatic",
  SYSTEM: "system",
} as const;
const INTENT_VIA = { PANEL: "panel" } as const;
const PROGRAMMATIC_VIA = {
  REFRESH: "refresh",
  SELF: "self",
  INIT: "init",
} as const;
const SYSTEM_VIA = { TEARDOWN: "teardown", RESET: "reset" } as const;
/** Public LAYER_VIEW_CHANGED hint categories. They are compared at runtime by
 *  third-party subscribers, so the union is derived from this table, not the
 *  other way around. */
const VIEW_CHANGE_HINT_KIND = {
  ROW: "row",
  MEMBERSHIP: "membership",
  ORDER: "order",
  VIEW: "view",
  AGGREGATE: "aggregate",
} as const;

export {
  VIEW_CHANGE_HINT_KIND,
  EVENTS,
  EVENT_POLICY,
  EVENT_POLICY_KIND,
  coreEventPolicy,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  INTENT_VIA,
  isVoidEvent,
};
export type { EventPolicy };
