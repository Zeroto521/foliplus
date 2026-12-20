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
  INTENT_VIA,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  publish,
} from "#core/event/index.js";

/** The two origins a style commit carries on the public bus: a panel write is
 *  user intent, a host call through LayerAPI is programmatic. One definition
 *  so no call site can drift a kind/via spelling. */
const STYLE_ORIGIN = {
  PANEL: { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  PROGRAMMATIC: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
} as const satisfies Record<string, EventOrigin>;

/** Announce one committed style change for a layer. Callers must have already
 *  accepted the write: a no-op or a failed write announces nothing. */
const announceStyleChange = (
  events: EventBus,
  id: string,
  origin: EventOrigin,
): void => {
  publish(events, EVENTS.LAYER_STYLE_CHANGE, { id }, origin);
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

export { announceStyleChange, commitStyle, STYLE_ORIGIN };
