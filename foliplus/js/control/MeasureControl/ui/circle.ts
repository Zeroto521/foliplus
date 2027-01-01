// control/MeasureControl/ui/circle — circle measurement UI
// MeasureControl circle UI — finalized circle edit bindings: center/radius drag, radius label, overlay, delete.
import * as CONST from "../const.js";
import { bindNodeDrag, markDragSyntheticClick } from "../edit.js";
import type { MeasureManager } from "../manager/index.js";
import { attachDelLifecycle } from "../mode/base.js";
import type { DragBind } from "../type.js";
import * as Util from "../util.js";
import { bindOpenOverlay } from "./util.js";
import { attachDelClick } from "#core/leaflet/index.js";

/** Options for attachCircleUi. */
interface CircleAttachOptions {
  layers: LayersHandle;
  circle: L.Circle;
  radiusLine: L.Polyline | null;
  radiusNode: L.CircleMarker | null;
  finalCenter: L.CircleMarker;
  delMarker: L.Marker;
  radiusLabel: L.Marker | null;
  onDelete: () => void;
  onEnd?: (latlng: L.LatLng) => void;
  /** Measurement id — groups this measurement's edit registrations. */
  id: string;
}

const attachCircleUi = (mgr: MeasureManager, opts: CircleAttachOptions): void => {
  const {
    layers,
    circle,
    radiusLine,
    radiusNode,
    finalCenter,
    delMarker,
    radiusLabel,
    onDelete,
    onEnd,
    id,
  } = opts;

  // Mutable slot, overwritten by registerEditDragToggle() below — the empty
  // default keeps disposal safe before that wiring runs.
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- mutable slot default
  let unregisterDragToggle: () => void = () => {};
  const dragBinds: DragBind[] = [];
  // The single radius label persists as a marker (updateLabel() only moves and
  // restyles it), so one registration survives for the measurement's life.
  /* eslint-disable @typescript-eslint/no-empty-function -- no radius label: nothing to unregister */
  const unregisterRadiusLabel = radiusLabel
    ? mgr.registerLabel(radiusLabel, CONST.LABEL_PRIORITY_BY_ROLE.RADIUS)
    : () => {};
  /* eslint-enable @typescript-eslint/no-empty-function */

  const lifecycle = attachDelLifecycle(mgr, layers, [delMarker], {
    id,
    dispose: () => {
      dragBinds.forEach(db => db.cleanup());
      unregisterRadiusLabel();
      unregisterDragToggle();
    },
    removeLayers: () => {
      layers.removeLayer(circle);
      if (radiusLine) layers.removeLayer(radiusLine);
      if (radiusNode) layers.removeLayer(radiusNode);
      layers.removeLayer(finalCenter);
      layers.removeLayer(delMarker);
      if (radiusLabel) layers.removeLayer(radiusLabel);
    },
    onDelete,
  });
  const deleteMeasurement = lifecycle.delete;
  const openOverlay = lifecycle.open;

  const updateLabel = () => {
    if (!radiusLabel) return;
    const r = circle.getRadius();
    const mid = Util.midpoint(circle.getLatLng(), radiusNode!.getLatLng());
    radiusLabel.setLatLng([mid.lat, mid.lng]);
    Util.setLabelText(radiusLabel, Util.formatDistance(r));
  };

  const centerDrag = bindNodeDrag(finalCenter, delMarker, mgr.map, {
    onDrag: (latlng: L.LatLng) => {
      const dx = latlng.lng - circle.getLatLng().lng;
      const dy = latlng.lat - circle.getLatLng().lat;
      circle.setLatLng(latlng);
      finalCenter.setLatLng(latlng);
      delMarker.setLatLng(latlng);
      if (radiusNode) {
        radiusNode.setLatLng({
          lat: radiusNode.getLatLng().lat + dy,
          lng: radiusNode.getLatLng().lng + dx,
        });
      }
      if (radiusLine) radiusLine.setLatLngs([latlng, radiusNode!.getLatLng()]);
      updateLabel();
    },
    onEnd: (latlng: L.LatLng) => {
      markDragSyntheticClick();
      onEnd?.(latlng);
    },
  });
  dragBinds.push(centerDrag);

  if (radiusNode) {
    const radiusDrag = bindNodeDrag(radiusNode, null, mgr.map, {
      onDrag: (latlng: L.LatLng) => {
        radiusNode.setLatLng(latlng);
        circle.setRadius(Util.distance(circle.getLatLng(), latlng));
        if (radiusLine) radiusLine.setLatLngs([circle.getLatLng(), latlng]);
        updateLabel();
      },
      onEnd: (latlng: L.LatLng) => {
        markDragSyntheticClick();
        onEnd?.(latlng);
      },
    });
    dragBinds.push(radiusDrag);
  }

  // Drag is gated by edit mode (not the overlay), so the center/radius node
  // are draggable as soon as edit mode is on — no click-first required.
  unregisterDragToggle = mgr.registerEditDragToggle(
    enabled => dragBinds.forEach(db => db.setEnabled(enabled)),
    id,
  );

  const attachInteraction = (layer: L.Layer) => bindOpenOverlay(layer, openOverlay);

  attachInteraction(circle);
  if (radiusLine) attachInteraction(radiusLine);
  if (radiusNode) attachInteraction(radiusNode);
  attachInteraction(finalCenter);
  if (radiusLabel) attachInteraction(radiusLabel);

  attachDelClick(delMarker, deleteMeasurement);
  bindOpenOverlay(delMarker, openOverlay);
};

export { attachCircleUi };
