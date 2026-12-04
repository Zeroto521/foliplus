// core/event/type — payload contracts for the semantic event bus.
// Pure types: the shapes `EVENTS` names, keyed by the event constants so a
// payload and its event name cannot drift apart. Lives beside `const.ts`
// because the map is keyed by that dictionary's values.
import {
  type EVENTS,
  type INTENT_VIA,
  type ORIGIN_KIND,
  type PROGRAMMATIC_VIA,
  type SYSTEM_VIA,
} from "./const.js";
import type { LayerKind } from "#core/layer/index.js";

/** One layer's registry/membership change: who (`id`) and what it is (`kind`).
 *  Both fields are stamped by the emitter from the registry entry, so a
 *  subscriber that only cares about point sources, or about one id, filters
 *  on the payload instead of walking the registry. */
interface LayerChangePayload {
  id: string;
  kind: LayerKind;
}

/** The user's visibility choice moved. Payload carries the fresh intent
 *  so a subscriber that mirrors the choice (checkbox state, external
 *  slider, mode badge) does not have to round-trip through the registry
 *  to read what the user just set. Same id-only carrier shape as
 *  LAYER_CHANGE — this one additionally carries the resolved value. */
interface LayerIntentChangePayload {
  id: string;
  kind: LayerKind;
  intent: { visible: boolean };
}

/** A layer's filter moved (component-internal). Id-only signal —
 *  the filter's owner (the component that declared `filterProvider`) has
 *  already applied and rendered the change when this publishes; observers
 *  that need the value pull it through the same `filterProvider`, never
 *  from the payload. Same carrier shape as LAYER_STYLE_CHANGE. */
interface LayerFilterChangePayload {
  id: string;
}

/** A bounded category+key signal about one part of the view that moved.
 *  Hints are advisory: subscribers pull the authoritative rows from
 *  LayerAPI.view(). More than the cap collapses to one aggregate hint. */
type ViewChangeHintKind = "row" | "membership" | "order" | "view" | "aggregate";

interface ViewChangeHint {
  readonly kind: ViewChangeHintKind;
  readonly key: string;
}

interface ViewChangedPayload {
  readonly version: number;
  readonly changes: readonly ViewChangeHint[];
}

interface EventPayloadMap {
  [EVENTS.LAYER_CHANGE]: LayerChangePayload;
  [EVENTS.LAYER_INTENT_CHANGE]: LayerIntentChangePayload;
  [EVENTS.LAYER_REMOVED]: { id: string };
  [EVENTS.LAYER_DELETED]: { id: string };
  [EVENTS.MODE_CHANGE]: { component: string; mode: string | null };
  [EVENTS.BEFORE_EXPORT]: { component: string };
  [EVENTS.AFTER_EXPORT]: { component: string };
  [EVENTS.LAYER_ITEM_COUNT_CHANGE]: { id: string };
  [EVENTS.LAYER_ITEM_CONTENT_CHANGE]: { id: string };
  [EVENTS.LAYER_STYLE_CHANGE]: { id: string };
  [EVENTS.CONTROL_ATTACHED]: { component: string };
  [EVENTS.LAYER_ITEM_ADDED]: { id: string };
  [EVENTS.LAYER_ITEM_UPDATED]: { id: string };
  [EVENTS.LAYER_ITEM_REFRESHED]: { id: string };
  [EVENTS.LAYER_CAPABILITY_CHANGED]: { id: string };
  [EVENTS.LAYER_ITEM_REMOVED]: { id: string };
  [EVENTS.LAYER_ROLE_COUNT_CHANGED]: { role: string };
  [EVENTS.LAYER_LIST_REBUILD]: void;
  [EVENTS.LAYER_VIEW_CHANGE]: void;
  [EVENTS.LAYER_VIEW_CHANGED]: ViewChangedPayload;
  [EVENTS.LAYER_NO_BASEMAP_CHANGED]: void;
  [EVENTS.OVERLAY_CLEAR]: void;
  [EVENTS.LAYER_FILTER_CHANGE]: LayerFilterChangePayload;
}

/** Who initiated this event — the metadata a subscriber uses to decide
 *  whether the change came from the user (panel interaction), another
 *  component (programmatic), or the framework's own lifecycle (teardown,
 *  reset). Discriminated on `kind`: `via` is a *controlled* vocabulary per
 *  kind, so an illegal combination (a user gesture with a system via) cannot
 *  be constructed at the type level. `via` is optional — a kind with no
 *  narrower route (a raw system teardown) omits it. */
type IntentVia = (typeof INTENT_VIA)[keyof typeof INTENT_VIA];
type ProgrammaticVia = (typeof PROGRAMMATIC_VIA)[keyof typeof PROGRAMMATIC_VIA];
type SystemVia = (typeof SYSTEM_VIA)[keyof typeof SYSTEM_VIA];

type EventOrigin =
  | {
      readonly kind: (typeof ORIGIN_KIND)["INTENT"];
      readonly via?: IntentVia;
    }
  | {
      readonly kind: (typeof ORIGIN_KIND)["PROGRAMMATIC"];
      readonly via?: ProgrammaticVia;
    }
  | {
      readonly kind: (typeof ORIGIN_KIND)["SYSTEM"];
      readonly via?: SystemVia;
    };

/** Metadata delivered alongside a payload. `origin` answers "who initiated
 *  this change"; `undefined` when the producer declared no source (see the
 *  origin-exempt convention). `revision` is the bus's monotonic delivery
 *  stamp: a subscriber can compare it with the state it already applied and
 *  drop a batch that was superseded while it sat queued. The meta object is
 *  stable per delivery and never leaks into the payload. */
interface EventMeta {
  /** Monotonic delivery revision — bumped once per dispatch that has at least
   *  one listener (a channel nobody watches costs no bump). */
  readonly revision: number;
  readonly origin?: EventOrigin;
}

export type { EventPayloadMap, EventOrigin, EventMeta, ViewChangeHint };
