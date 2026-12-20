// core/layer/styleCommit — the one style-commit announcement.
//
// A style write has one owner (the LayerControl style dimensions or a
// component's delegated `styleApply`), but every subscriber sees the same
// public event. Announcing from each owner would make "one committed change"
// depend on which owner ran; this module is the single place that decides
// whether an accepted write is announced.
import { EVENTS, type EventBus, type EventOrigin, publish } from "#core/event/index.js";

/** Announce one committed style change for a layer. Callers must have already
 *  accepted the write: a no-op or a failed write announces nothing. */
const announceStyleChange = (
  events: EventBus,
  id: string,
  origin: EventOrigin,
): void => {
  publish(events, EVENTS.LAYER_STYLE_CHANGE, { id }, origin);
};

export { announceStyleChange };
