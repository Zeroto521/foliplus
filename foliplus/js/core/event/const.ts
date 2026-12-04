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
  /** The registry or map membership changed for one layer: registered,
   *  unregistered, reordered, toggled on/off, or re-attached. Carries the
   *  layer's id and kind so subscribers never re-query the registry.
   *
   *  Semantic scope: this is *effective* visibility — the layer's actual
   *  map-membership flip after policy (focus, zoom range) has been applied.
   *  The user's own intent is a separate channel; see LAYER_INTENT_CHANGE. */
  LAYER_CHANGE: "foliplus:layer:change",
  /** The user's own visibility choice changed (`intent.visible`),
   *  independent of whether the layer's effective map-membership also
   *  changed. Policy (zoom range, focus) may gate the effective flip, so
   *  a user who checks a box while the layer sits outside its zoom range
   *  fires this event without a LAYER_CHANGE — subscribers that mirror
   *  the user's intent in their own UI (checkboxes, sliders, controls)
   *  ride this channel, not LAYER_CHANGE. Fires from the executor's
   *  intent diff, so every write path (API, panel checkbox, bulk toggle)
   *  reaches the bus through one point.
   *
   *  Extensibility rule for future per-dimension intent events (opacity,
   *  zoom range, style): a new public event must follow this same shape
   *  — independent intent channel, semantic separation from LAYER_CHANGE,
   *  emit only when the user's stored choice actually moved. */
  LAYER_INTENT_CHANGE: "foliplus:layer:intent-change",
  /** A layer left the registry through the generic teardown
   *  (`unregisterLayer`): the id is gone from the registry but stays
   *  registerable — nothing about a teardown says the user's stored state is
   *  unwanted, so a component that empties itself re-registers cleanly. This
   *  is emitted by *every* unregister path, including a component's own
   *  empty-data self-unregister, so it must never be read as "the user
   *  deleted this". */
  LAYER_REMOVED: "foliplus:layer:removed",
  /** The user deleted a component-owned layer from the panel. Emitted only
   *  by `deleteLayer` for layers that own `styleSetters` — the id is not
   *  retired and the component owns the data wipe (Measure `clearAll`,
   *  Heatmap reset). Component-owned deletes never emit LAYER_REMOVED, and
   *  user-added layer deletes never emit this: the two channels are disjoint
   *  per deletion path. */
  LAYER_DELETED: "foliplus:layer:deleted",
  /** A component's active mode changed (measurement start/stop, search mode switch). */
  MODE_CHANGE: "foliplus:mode:change",
  /** Export process started (crop locked / download initiated). */
  BEFORE_EXPORT: "foliplus:export:before",
  /** Export completed (success / failure / abort). */
  AFTER_EXPORT: "foliplus:export:after",
  /** A layer's feature count changed (data update / feature add/remove). */
  LAYER_ITEM_COUNT_CHANGE: "foliplus:layer:item-count-change",
  /** A layer's content changed (features/fields/geometry); all layer-scope
   *  derived caches are invalidated by the single dataChanged funnel. */
  LAYER_ITEM_CONTENT_CHANGE: "foliplus:layer:item-content-change",
  /** A layer's style value changed — subscribers pull the fresh value from
   *  the layer's styleProvider (the event carries the id, never the value). */
  LAYER_STYLE_CHANGE: "foliplus:layer:style-change",
  /** A control finished attaching to the map (onAdd complete). Lets
   *  LayerControl run its init pass from a ready signal instead of a timer. */
  CONTROL_ATTACHED: "foliplus:control:attached",
  /** A new row entered the panel: the registry accepted a fresh id and the
   *  list needs to insert a row for it. Carries the id — subscribers that
   *  need the row's fields pull the LayerInfo from the registry (the id is
   *  the sole carrier; the event is a signal, not a data pipe). */
  LAYER_ITEM_ADDED: "foliplus:layer:item-added",
  /** An existing row was re-registered: its content or metadata changed and
   *  the row needs updating. Same "id-only" payload contract as LAYER_ITEM_ADDED. */
  LAYER_ITEM_UPDATED: "foliplus:layer:item-updated",
  /** A row's cells should re-render from the current state — the checkbox,
   *  type icon, count and label columns all re-read the layer's live values.
   *  Fired after every registration path (new row, re-registration) so the
   *  row reflects the state written by the preceding applyIntentState pass. */
  LAYER_ITEM_REFRESHED: "foliplus:layer:item-refreshed",
  /** A surface's capability projection changed during an ordering pass — a
   *  foreign leaf left a registered tree and an opacity write became honest
   *  again, or a mixed tree degraded an axis. Id-only, like the row signals:
   *  a subscriber reads the fresh projection from the surface. Separate from
   *  LAYER_ITEM_REFRESHED because it is raised *inside* the ordering pass: a
   *  throwing observer must not fail a reprice, so the policy is
   *  notification, not terminal. */
  LAYER_CAPABILITY_CHANGED: "foliplus:layer:capability-changed",
  /** A row left the panel through the generic teardown path (unregisterLayer)
   *  — a wider reach than LAYER_REMOVED for the UI subscribers: the fields
   *  cache, the style-dimension apply schedulers, and the role toggle-all
   *  must all reconcile. Kept disjoint from LAYER_REMOVED (registry contract)
   *  so the two channels stay separately subscribable. */
  LAYER_ITEM_REMOVED: "foliplus:layer:item-removed",
  /** The role's row count shifted (a row joined or left, the toggle-all
   *  checkbox tri-state may have changed) — the role's row-count summary
   *  needs recomputing. Fires with LAYER_ITEM_ADDED / LAYER_ITEM_UPDATED /
   *  LAYER_ITEM_REMOVED when the count is affected, and on its own after a
   *  user delete. */
  LAYER_ROLE_COUNT_CHANGED: "foliplus:layer:role-count-changed",
  /** The panel's row order changed: bringLayerToFront, moveLayerUp/Down and
   *  the drag drop all route here through the controller's reorder commit
   *  funnel, so every reorder entrance publishes the same announcement. A
   *  pure reorder — membership is unchanged, so the in-tree subscriber
   *  relocates displaced rows in place (syncRowOrder) rather than rebuilding
   *  the list. The name is historical: the signal means "order changed",
   *  not "rebuild" (paths that change row structure — fold, attach — still
   *  do the full rebuild, on their own initiative rather than through this
   *  event). */
  LAYER_LIST_REBUILD: "foliplus:layer:list-rebuild",
  /** The public layer view changed (order, membership or doc identity).
   *  Void signal: subscribers re-read LayerAPI.view(). Published once at the
   *  end of applyDoc so rows/z/folder mirror and the view cannot drift. */
  /** @deprecated Retained as a void compatibility channel. New subscribers
   *  should use LAYER_VIEW_CHANGED, which carries the View version; removal is a
   *  separate breaking release. */
  LAYER_VIEW_CHANGE: "foliplus:layer:view-change",
  /** The public layer view moved. Versioned notification: payload carries the
   *  one version allocated at the resolve exit plus bounded category+key hints.
   *  Subscribers still read the full view from LayerAPI.view(). */
  LAYER_VIEW_CHANGED: "foliplus:layer:view-changed",
  /** The solid-color basemap row's state changed — the panel's no-basemap
   *  hint / row state needs recomputing. Only deleteLayer of the color id
   *  fires this in-tree today. */
  LAYER_NO_BASEMAP_CHANGED: "foliplus:layer:no-basemap-changed",
  /** A floating overlay is being opened — every peer overlay (menu, attrs,
   *  style, rename, focus, and Leaflet's popups) tears itself down. Each
   *  peer subscribes to this and decides for itself whether to close and
   *  how: the menu returns focus to its row, the panels don't, rename
   *  commits rather than cancels. Payload-less signal — subscribers decide
   *  their own teardown shape; map teardown does not route through this
   *  channel (unbindEvents calls the close functions directly so a
   *  third-party `off` cannot leave a panel open). */
  OVERLAY_CLEAR: "foliplus:layer:overlay-clear",
  /** Component-internal filter signal: the filter's owner (the
   *  component that declared `filterProvider` / `filterSetter` — Heatmap
   *  today) applied a filter write from the LayerControl panel and has
   *  already re-rendered when this publishes. Observers pull the fresh
   *  model through the same `filterProvider`; the payload is id-only, a
   *  signal rather than a data pipe. This is *not* a public intent
   *  event — the public intent channel (LAYER_INTENT_CHANGE) carries
   *  `{visible}` and stays untouched until the full
   *  four-step protocol (LayerOverride / INTENT / LIVE / PARSE_OVERRIDE)
   *  for `filter` as its own dimension. Notification: the owner's local
   *  convergence (state + render) must never be interrupted by an
   *  observer's failure. */
  LAYER_FILTER_CHANGE: "foliplus:layer:filter-change",
} as const;

/** One event's publish policy — the exception contract is declared on the
 *  event, not chosen at each call site.
 *
 *  - `terminal`: the event is the operation's last step (a registration or
 *    retirement close, AFTER_EXPORT). Every listener runs; the first failure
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

/** Every event declares its policy; a missing key is a compile error, so a
 *  new event cannot silently inherit a default it did not choose. */
const EVENT_POLICY: Record<EventName, EventPolicy> = {
  [EVENTS.MODE_CHANGE]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.BEFORE_EXPORT]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.OVERLAY_CLEAR]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.CONTROL_ATTACHED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_CHANGE]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_INTENT_CHANGE]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_REMOVED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_DELETED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.AFTER_EXPORT]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ITEM_COUNT_CHANGE]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ITEM_CONTENT_CHANGE]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_STYLE_CHANGE]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ITEM_ADDED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ITEM_UPDATED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ITEM_REFRESHED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_CAPABILITY_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_ITEM_REMOVED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_ROLE_COUNT_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_LIST_REBUILD]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_VIEW_CHANGE]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_VIEW_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
  [EVENTS.LAYER_NO_BASEMAP_CHANGED]: { kind: EVENT_POLICY_KIND.TERMINAL },
  [EVENTS.LAYER_FILTER_CHANGE]: { kind: EVENT_POLICY_KIND.NOTIFICATION },
};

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
  [EVENTS.LAYER_LIST_REBUILD]: true,
  [EVENTS.LAYER_VIEW_CHANGE]: true,
  [EVENTS.LAYER_NO_BASEMAP_CHANGED]: true,
  [EVENTS.OVERLAY_CLEAR]: true,
} satisfies Record<VoidEventName, true>;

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

export {
  EVENTS,
  EVENT_POLICY,
  EVENT_POLICY_KIND,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  INTENT_VIA,
  isVoidEvent,
};
export type { EventPolicy };
