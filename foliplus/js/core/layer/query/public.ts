// core/layer/query/public — the public LayerApi type face: version, command kinds, event whitelist and the frozen capability record.
//
// The public LayerApi type face: the numeric contract version, the public
// command kinds, the public event whitelist and the frozen capability record.
// Nothing here is wired yet; the stub and the controller must share these
// exact references when they are (toBe).
import { DIM, LAYER_KIND } from "../const.js";
import type { LayerCommand } from "./type.js";
import { EVENTS } from "#core/event/index.js";

/** Structural contract version: a numeric literal, so the capability record
 *  carries the same value with no string-to-number conversion. */
const LAYER_API_VERSION = 10 as const;

/** Version of the host callback contract a surface registers with. One source:
 *  the registration type, the runtime validation and the capability record read
 *  the same literal, so a bump cannot land on one face only. */
const FILTER_HOST_CONTRACT_VERSION = 1 as const;

/** Command kinds a caller may dispatch through the public surface.
 *
 *  One named member per command: production code and third-party controls
 *  dispatch `LAYER_COMMAND.FILTER_RESET` instead of spelling the string. The
 *  `LayerCommand` union derives its `kind` fields from this object, so a
 *  member without a command arm (or the reverse) cannot compile.
 *
 *  The kind list below is derived from the same members. */
const LAYER_COMMAND = Object.freeze({
  VISIBILITY: "visibility",
  UI_INTENT: "uiIntent",
  FILTER: "filter",
  FILTER_RESET: "filterReset",
  FILTER_DROP: "filterDrop",
  FILTER_REVALIDATE: "filterRevalidate",
} as const);

/** Command kinds a caller may dispatch through the public surface.
 *
 *  Both halves are compiler-checked against the command type: `satisfies`
 *  rejects a listed kind the dispatcher does not accept, and the assertion
 *  below rejects a command kind that is not listed. Advertising a command that
 *  cannot be dispatched (or forgetting to advertise one) therefore cannot
 *  compile, instead of only failing at the call site. */
const LAYER_COMMAND_KINDS = Object.freeze([
  LAYER_COMMAND.VISIBILITY,
  LAYER_COMMAND.UI_INTENT,
  LAYER_COMMAND.FILTER,
  LAYER_COMMAND.FILTER_RESET,
  LAYER_COMMAND.FILTER_DROP,
  LAYER_COMMAND.FILTER_REVALIDATE,
] as const satisfies readonly LayerCommand["kind"][]);

// Compile-time exhaustiveness assertion; void keeps it alive under noUnusedLocals.
const EVERY_COMMAND_KIND_LISTED: Exclude<
  LayerCommand["kind"],
  (typeof LAYER_COMMAND_KINDS)[number]
> extends never
  ? true
  : never = true;
void EVERY_COMMAND_KIND_LISTED;

// The reverse direction: a named member with no command arm is also drift.
const EVERY_COMMAND_IN_THE_UNION: Exclude<
  (typeof LAYER_COMMAND)[keyof typeof LAYER_COMMAND],
  LayerCommand["kind"]
> extends never
  ? true
  : never = true;
void EVERY_COMMAND_IN_THE_UNION;

/** The public event whitelist: internal channels never appear here. */
const PUBLIC_LAYER_EVENTS = Object.freeze([
  EVENTS.LAYER_VIEW_CHANGED,
  EVENTS.LAYER_VISIBILITY_INTENT_CHANGED,
  EVENTS.LAYER_FILTER_CHANGED,
  EVENTS.LAYER_STYLE_CHANGED,
  EVENTS.LAYER_CONTENT_CHANGED,
  EVENTS.CONTROL_ATTACHED,
  EVENTS.LAYER_SHOWN_CHANGED,
  EVENTS.LAYER_MEMBERSHIP_CHANGED,
] as const);

/** Every public failure code, grouped by the face that can produce it.
 *
 *  One frozen table: the command funnel, the visibility composition and the
 *  dispatch result read the same members, so a code cannot exist on one face
 *  and be missing on another. Values carry their family prefix; the derived
 *  LayerReason union (query/type.ts) is the only type over them.
 */
const LAYER_REASON = Object.freeze({
  commandRejection: Object.freeze({
    UNKNOWN_TYPE: "commandRejection.unknownType",
    INVALID_DOC: "commandRejection.invalidDoc",
    INVALID_PERSIST: "commandRejection.invalidPersist",
    /** Queued behind the running apply; no synchronous outcome exists yet.
     *  The command still runs once when the outer apply drains - do not retry. */
    REENTRANT: "commandRejection.reentrant",
  }),
  visibility: Object.freeze({
    DECLARED: "visibility.declared",
    CONTAINER: "visibility.container",
    ZOOM: "visibility.zoom",
    OPACITY: "visibility.opacity",
    FILTER: "visibility.filter",
  }),
  dispatch: Object.freeze({
    UNSUPPORTED: "dispatch.unsupportedCommand",
    UNKNOWN_ID: "dispatch.unknownId",
    NOT_ATTACHED: "dispatch.notAttached",
  }),
  filter: Object.freeze({
    UNKNOWN_LAYER: "filter.unknownLayer",
    UNKNOWN_SOURCE: "filter.unknownSource",
    NOT_HOST_OWNER: "filter.notHostOwner",
    INVALID_VALUE: "filter.invalidValue",
    HOST_ERROR: "filter.hostError",
    HOST_CONFLICT: "filter.hostConflict",
  }),
});

/** Move directions a caller may pass to `LayerApi.moveLayer`. One frozen
 *  table: the public signature, the controller's branch, and every consumer
 *  read the same members, so a direction cannot drift between the type and
 *  the runtime. The direction is a compile-time discriminant (never persisted,
 *  never in an event payload), so the `LayerMove` union derives from it. */
const LAYER_MOVE = Object.freeze({
  UP: "up",
  DOWN: "down",
  FRONT: "front",
} as const);

/** The direction union of `LayerApi.moveLayer`, derived from `LAYER_MOVE` so
 *  the public type and the runtime table cannot drift. */
type LayerMove = (typeof LAYER_MOVE)[keyof typeof LAYER_MOVE];

/** One frozen capability record: the stub and the controller read the same
 *  object. This is the GLOBAL API shape, not a per-layer capability profile -
 *  what one layer's carrier can do lives in runtime/capabilityProbe.ts
 *  (CAPABILITY_PROFILE) and is a different fact with a similar name. */
const LAYER_API_CAPABILITIES = Object.freeze({
  version: LAYER_API_VERSION,
  commands: LAYER_COMMAND_KINDS,
  events: PUBLIC_LAYER_EVENTS,
  dimensions: Object.freeze(Object.values(DIM)),
  kinds: Object.freeze(Object.values(LAYER_KIND)),
  register: Object.freeze({ transient: false, layerType: false, rowAction: false }),
  filter: Object.freeze({ hostContract: FILTER_HOST_CONTRACT_VERSION }),
} as const);

export {
  FILTER_HOST_CONTRACT_VERSION,
  LAYER_API_CAPABILITIES,
  LAYER_COMMAND,
  LAYER_MOVE,
  LAYER_REASON,
};
export type { LayerMove };
