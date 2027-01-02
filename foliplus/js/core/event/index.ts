// core/event — cross-component event bus (per-map, singular dir).
export { ensureEvents } from "./eventBus.js";
export { subscribe } from "./subscription.js";
export {
  EVENTS,
  EVENT_POLICY,
  EVENT_POLICY_KIND,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  INTENT_VIA,
  VIEW_CHANGE_HINT_KIND,
} from "./const.js";
export { EVENT_ORIGIN } from "./origin.js";
export type {
  EventPayloadMap,
  EventOrigin,
  EventMeta,
  ViewChangeHint,
} from "./type.js";
export {
  EventBus,
  LISTENER_PHASE,
  SettledOperation,
  publish,
} from "./eventBus.js";
export type {
  DispatchFailure,
  EventHandler,
  EventSubscriptionApi,
  ListenerPhase,
} from "./eventBus.js";
export type { ComponentEventClaim, ControlEventProducer } from "./producer.js";
