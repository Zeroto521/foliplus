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
export type {
  EventPayloadMap,
  EventOrigin,
  EventMeta,
  ViewChangeHint,
} from "./type.js";
export { EventBus, SettledOperation, publish } from "./eventBus.js";
export type {
  DispatchFailure,
  EventHandler,
  EventSubscriptionAPI,
  ListenerPhase,
} from "./eventBus.js";
export { createOwnerRegistration } from "./producer.js";
export type {
  ControlEventProducer,
  OwnerDescriptor,
  OwnerNeeds,
  OwnerRegistration,
  ProducerTransport,
} from "./producer.js";
