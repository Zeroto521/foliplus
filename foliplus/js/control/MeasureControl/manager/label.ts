// control/MeasureControl/manager/label — label and measurement-list methods installed on MeasureManager.prototype.
import { mapProjector, placeLabels } from "../collision.js";
import type { CollidableLabel } from "../type.js";
import * as Util from "../util.js";
import type { MeasureManager } from "./index.js";
import { EVENTS, INTENT_VIA, ORIGIN_KIND, publish } from "#core/event/index.js";

const LABEL_MAP_EVENTS: Array<"moveend" | "zoomend" | "resize"> = [
  "moveend",
  "zoomend",
  "resize",
];

const setLabelsVisible = function (this: MeasureManager, visible: boolean): void {
  this.labelShow = visible;
  for (const { marker } of this.collidableLabels) {
    const chip = Util.labelChipOf(marker);
    if (chip) chip.style.visibility = visible ? "" : "hidden";
  }
  if (visible) this.scheduleLabelPlan();
  publish(
    this.events,
    EVENTS.LAYER_STYLE_CHANGE,
    { id: this.layerId },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
};

const setLabelCollide = function (this: MeasureManager, on: boolean): void {
  this.labelCollide = on;
  this.scheduleLabelPlan();
  publish(
    this.events,
    EVENTS.LAYER_STYLE_CHANGE,
    { id: this.layerId },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
};

const registerLabel = function (
  this: MeasureManager,
  marker: L.Marker,
  priority: number,
): () => void {
  const label: CollidableLabel = { marker, priority };
  this.collidableLabels.push(label);
  // Respect a label_show=False initial state: hide the chip immediately so
  // a newly registered label does not flash visible before the next plan.
  if (!this.labelShow) {
    const chip = Util.labelChipOf(marker);
    if (chip) chip.style.visibility = "hidden";
  }
  this.bindLabelMapEvents();
  this.scheduleLabelPlan();

  return () => {
    this.collidableLabels = this.collidableLabels.filter(l => l !== label);
    if (this.collidableLabels.length) {
      // A surviving label lost a competitor, so re-plan to possibly restore
      // a chip that was hidden because of this one.
      this.scheduleLabelPlan();
    } else {
      this.unbindLabelMapEvents();
    }
  };
};

const bindLabelMapEvents = function (this: MeasureManager): void {
  if (this.onLabelMapMove) return;
  const handler = () => this.scheduleLabelPlan();
  this.onLabelMapMove = handler;
  // listener-exempt: map-level label refresh events are paired by unbindLabelMapEvents on teardown
  LABEL_MAP_EVENTS.forEach(ev => this.map.on(ev, handler));
};

const unbindLabelMapEvents = function (this: MeasureManager): void {
  if (!this.onLabelMapMove) return;
  const handler = this.onLabelMapMove;
  LABEL_MAP_EVENTS.forEach(ev => this.map.off(ev, handler));
  this.onLabelMapMove = null;
};

const planLabels = function (this: MeasureManager): void {
  if (this.collidableLabels.length === 0) return;
  placeLabels(
    this.collidableLabels,
    mapProjector(this.map),
    this.labelCollide,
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
