// core/layer/query/public.ts
//
// The public LayerAPI type face: the version string and its one numeric
// derivation, the public command kinds, the public event whitelist and the
// frozen capability record. Nothing here is wired yet; the stub and the
// controller must share these exact references when they are (toBe).
import { EVENTS } from "#core/event/index.js";
import { DIM, LAYER_KIND } from "../const.js";

/** Human-readable structural version; the numeric capability version derives. */
const LAYER_API_VERSION = "1" as const;

/** Command kinds a caller may dispatch through the public surface. */
const LAYER_COMMAND_KINDS = Object.freeze(["visibility"] as const);
type LayerCommandKind = (typeof LAYER_COMMAND_KINDS)[number];

/** The public event whitelist (§3.4): internal channels never appear here. */
const PUBLIC_LAYER_EVENTS = Object.freeze([
  EVENTS.LAYER_VIEW_CHANGED,
  EVENTS.LAYER_INTENT_CHANGE,
  EVENTS.LAYER_FILTER_CHANGE,
  EVENTS.LAYER_STYLE_CHANGE,
  EVENTS.LAYER_ITEM_CONTENT_CHANGE,
  EVENTS.CONTROL_ATTACHED,
  EVENTS.LAYER_CHANGE,
] as const);

/** One frozen capability record: the stub and the controller read the same object. */
const LAYER_API_CAPABILITIES = Object.freeze({
  version: Number(LAYER_API_VERSION),
  commands: LAYER_COMMAND_KINDS,
  events: PUBLIC_LAYER_EVENTS,
  dims: Object.freeze(Object.values(DIM)),
  kinds: Object.freeze(Object.values(LAYER_KIND)),
  register: Object.freeze({ transient: false, layerType: false, rowAction: false }),
  filter: Object.freeze({ hosts: true }),
} as const);
type LayerApiCapabilities = typeof LAYER_API_CAPABILITIES;

export { LAYER_API_CAPABILITIES, LAYER_API_VERSION };
