// control/MeasureControl/manager/label — label and measurement-list methods; take the host as their first argument.
import { mapProjector, placeLabels } from "../collision.js";
import type { CollidableLabel } from "../type.js";
import * as Util from "../util.js";
import type { MeasureHost } from "./host.js";
import { EVENTS, INTENT_VIA, ORIGIN_KIND, publish } from "#core/event/index.js";

const LABEL_MAP_EVENTS: Array<"moveend" | "zoomend" | "resize"> = [
  "moveend",
  "zoomend",
  "resize",
];

const setLabelsVisible = function (host: MeasureHost, visible: boolean): void {
  host.labelShow = visible;
  for (const { marker } of host.collidableLabels) {
    const chip = Util.labelChipOf(marker);
    if (chip) chip.style.visibility = visible ? "" : "hidden";
  }
  if (visible) host.scheduleLabelPlan();
  publish(
    host.events,
    EVENTS.LAYER_STYLE_CHANGE,
    { id: host.layerId },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
};

const setLabelCollide = function (host: MeasureHost, on: boolean): void {
  host.labelCollide = on;
  host.scheduleLabelPlan();
  publish(
    host.events,
    EVENTS.LAYER_STYLE_CHANGE,
    { id: host.layerId },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
};

const registerLabel = function (
  host: MeasureHost,
  marker: L.Marker,
  priority: number,
): () => void {
  const label: CollidableLabel = { marker, priority };
  host.collidableLabels.push(label);
  // Respect a label_show=False initial state: hide the chip immediately so
  // a newly registered label does not flash visible before the next plan.
  if (!host.labelShow) {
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

const bindLabelMapEvents = function (host: MeasureHost): void {
  if (host.onLabelMapMove) return;
  const handler = () => host.scheduleLabelPlan();
  host.onLabelMapMove = handler;
  // listener-exempt: map-level label refresh events are paired by unbindLabelMapEvents on teardown
  LABEL_MAP_EVENTS.forEach(ev => host.map.on(ev, handler));
};

const unbindLabelMapEvents = function (host: MeasureHost): void {
  if (!host.onLabelMapMove) return;
  const handler = host.onLabelMapMove;
  LABEL_MAP_EVENTS.forEach(ev => host.map.off(ev, handler));
  host.onLabelMapMove = null;
};

const planLabels = function (host: MeasureHost): void {
  if (host.collidableLabels.length === 0) return;
  placeLabels(
    host.collidableLabels,
    mapProjector(host.map),
    host.labelCollide,
    Util.labelChipOf,
  );
};

const labelMethods = {
  setLabelsVisible,
  setLabelCollide,
  registerLabel,
  bindLabelMapEvents,
  unbindLabelMapEvents,
  planLabels,
};

export { labelMethods };
