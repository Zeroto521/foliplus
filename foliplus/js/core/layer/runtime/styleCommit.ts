// core/layer/runtime/styleCommit — the one style-commit funnel.
//
// A style write has one owner (a LayerControl style dimension or a component's
// delegated `styleApply`), but every subscriber sees the same public event.
// Announcing from each owner would make "one committed change" depend on which
// owner ran; this module owns both the write-then-announce order and the public
// origin vocabulary, so a write path cannot forget or double the event.
import {
  EVENTS,
  type EventBus,
  type EventOrigin,
  publish,
} from "#core/event/index.js";

/** Announce one committed style change for a layer. Module-private: only
 *  commitStyle is exported, so nobody can announce without reporting a
 *  changed write. */
const announceStyleChange = (
  events: EventBus,
  id: string,
  origin: EventOrigin,
): void => {
  publish(events, EVENTS.LAYER_STYLE_CHANGED, { id }, origin);
};

/** Run one owner write and announce it exactly when it changed something.
 *  The write runs first: a throw propagates untouched and announces nothing,
 *  and a `false` return is a no-op that announces nothing. This is the only
 *  place that pairs "changed" with "announced". */
const commitStyle = (
  events: EventBus,
  id: string,
  apply: () => boolean,
  origin: EventOrigin,
): boolean => {
  const changed = apply();
  if (changed) announceStyleChange(events, id, origin);
  return changed;
};

export { commitStyle };
