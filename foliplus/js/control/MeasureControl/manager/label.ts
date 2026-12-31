// control/MeasureControl/manager/label — label and measurement-list methods; take the host as their first argument.
import { mapProjector, placeLabels } from "../collision.js";
import type { CollidableLabel } from "../type.js";
import * as Util from "../util.js";
import type { MeasureHost } from "./type.js";

const LABEL_MAP_EVENTS: Array<"moveend" | "zoomend" | "resize"> = [
  "moveend",
  "zoomend",
  "resize",
];

const setLabelsVisible = (host: MeasureHost, isVisible: boolean): void => {
  host.isLabelShown = isVisible;
  for (const { marker } of host.collidableLabels) {
    const chip = Util.labelChipOf(marker);
    if (chip) chip.style.visibility = isVisible ? "" : "hidden";
  }
  if (isVisible) host.scheduleLabelPlan();
};

const setLabelCollide = (host: MeasureHost, on: boolean): void => {
  host.isLabelCollisionAvoided = on;
  host.scheduleLabelPlan();
};

const registerLabel = (
  host: MeasureHost,
  marker: L.Marker,
  priority: number,
): (() => void) => {
  const label: CollidableLabel = { marker, priority };
  host.collidableLabels.push(label);
  // Respect a isLabelShown=false initial state: hide the chip immediately so
  // a newly registered label does not flash visible before the next plan.
  if (!host.isLabelShown) {
    const chip = Util.labelChipOf(marker);
    if (chip) chip.style.visibility = "hidden";
  }
  host.bindLabelMapEvents();
  host.scheduleLabelPlan();

  return () => {
    host.collidableLabels = host.collidableLabels.filter(l => l !== label);
    if (host.collidableLabels.length) {
      // A surviving label lost a competitor, so re-plan to possibly restore
      // a chip that was hidden because of this one.
      host.scheduleLabelPlan();
    } else {
      host.unbindLabelMapEvents();
    }
  };
};

const bindLabelMapEvents = (host: MeasureHost): void => {
  if (host.onLabelMapMove) return;
  const handler = () => host.scheduleLabelPlan();
  host.onLabelMapMove = handler;
  // listener-exempt: map-level label refresh events are paired by unbindLabelMapEvents on teardown
  LABEL_MAP_EVENTS.forEach(ev => host.map.on(ev, handler));
};

const unbindLabelMapEvents = (host: MeasureHost): void => {
  if (!host.onLabelMapMove) return;
  const handler = host.onLabelMapMove;
  LABEL_MAP_EVENTS.forEach(ev => host.map.off(ev, handler));
  host.onLabelMapMove = null;
};

const planLabels = (host: MeasureHost): void => {
  if (host.collidableLabels.length === 0) return;
  // isLabelShown=false owns the same `visibility` property as collision, and a
  // placement pass unconditionally clears it on every chip it keeps. The plan
  // is the single entry point for every re-show path (registration, map move,
  // filter replay, collide toggle), so the user's hide is enforced here:
  // nothing re-shows a chip until setLabelsVisible(true) schedules a plan again.
  if (!host.isLabelShown) return;
  placeLabels(
    host.collidableLabels,
    mapProjector(host.map),
    host.isLabelCollisionAvoided,
    Util.labelChipOf,
  );
};

const LABEL_METHODS = {
  setLabelsVisible,
  setLabelCollide,
  registerLabel,
  bindLabelMapEvents,
  unbindLabelMapEvents,
  planLabels,
};

export { LABEL_METHODS };
