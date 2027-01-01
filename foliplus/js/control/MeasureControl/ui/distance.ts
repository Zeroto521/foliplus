// control/MeasureControl/ui/distance — distance measurement UI
// MeasureControl distance UI — finalized distance edit bindings: node ✕ handles, segment labels, drag, overlay, delete.
import * as CONST from "../const.js";
import { bindNodeDrag, markDragSyntheticClick } from "../edit.js";
import type { MeasureManager } from "../manager/index.js";
import { attachDelLifecycle, mountMeasureDelIcon } from "../mode/base.js";
import type { DragBind } from "../type.js";
import * as Util from "../util.js";
import {
  bindOpenOverlay,
  bindSegmentLabels,
  findPointIndex,
  resortLayers,
} from "./util.js";
import { attachDelClick } from "#core/leaflet/index.js";

/** Options for attachDistanceUi. */
interface DistanceAttachOptions {
  layers: LayersHandle;
  finalPoly: L.Polyline;
  nodeMarkers: L.CircleMarker[];
  segLabels: L.Marker[];
  onDelete: () => void;
  onUpdate: (points: L.LatLng[]) => void;
  points: L.LatLng[];
  /** Measurement id — groups this measurement's edit registrations. */
  id: string;
}

const attachDistanceUi = (mgr: MeasureManager, opts: DistanceAttachOptions): void => {
  const { layers, finalPoly, nodeMarkers, segLabels, onDelete, onUpdate, points, id } =
    opts;
  // The last label ends with the cumulative total, so it wins a collision
  // against any per-segment label — losing it would drop the line's length.
  const totalPriority = (i: number): number =>
    i === segLabels.length - 1
      ? CONST.LABEL_PRIORITY_BY_ROLE.TOTAL
      : CONST.LABEL_PRIORITY_BY_ROLE.SEGMENT;
  const nodeDelMarkers: L.Marker[] = [];
  const dragBinds: DragBind[] = [];
  let unregisterSegLabels = bindSegmentLabels(mgr, segLabels, totalPriority);
  // Mutable slot, overwritten by registerEditDragToggle() below — the empty
  // default keeps disposal safe before that wiring runs.
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- mutable slot default
  let unregisterDragToggle: () => void = () => {};

  const relabel = () => {
    let cumulative = 0;
    segLabels.forEach((label, i) => {
      cumulative += Util.distance(points[i], points[i + 1]);
      const mid = Util.midpoint(points[i], points[i + 1]);
      label.setLatLng([mid.lat, mid.lng]);
      label.setIcon(
        Util.buildMidLabelDivIcon(
          Util.formatSegmentLabel(mgr, points[i], points[i + 1], cumulative),
        ),
      );
    });
    // Unregister the previous registrations before re-binding, otherwise the
    // old entries leak into collidableLabels and the planner hides the
    // duplicates — labels vanish after the first node drag.
    unregisterSegLabels();
    unregisterSegLabels = bindSegmentLabels(mgr, segLabels, totalPriority);
  };

  const lifecycle = attachDelLifecycle(mgr, layers, nodeDelMarkers, {
    id,
    dispose: () => {
      dragBinds.forEach(db => db.cleanup());
      unregisterSegLabels();
      unregisterDragToggle();
    },
    removeLayers: () => {
      layers.removeLayer(finalPoly, ...nodeMarkers, ...segLabels, ...nodeDelMarkers);
    },
    onDelete,
  });
  const deleteMeasurement = lifecycle.delete;
  const openOverlay = lifecycle.open;
  // Drag is gated by edit mode (not the overlay), so nodes are draggable as
  // soon as edit mode is on — no click-first required.
  unregisterDragToggle = mgr.registerEditDragToggle(
    enabled => dragBinds.forEach(db => db.setEnabled(enabled)),
    id,
  );

  nodeMarkers.forEach((node, index) => {
    const isFirst = index === 0;
    const isLastWhenTwo = points.length === 2 && index === 1;
    const title =
      isFirst || isLastWhenTwo
        ? mgr.translate("delete_all")
        : mgr.translate("delete_node");
    const delMarker = mountMeasureDelIcon(
      layers,
      node.getLatLng(),
      { title },
      isFirst || isLastWhenTwo
        ? deleteMeasurement
        : () => {
            const latlng = node.getLatLng();
            const ptIdx = findPointIndex(points, latlng);
            if (ptIdx === -1) return;
            const lblIdx = ptIdx - 1;
            points.splice(ptIdx, 1);
            layers.removeLayer(node, delMarker);
            layers.removeLayer(segLabels[lblIdx]);
            segLabels.splice(lblIdx, 1);
            nodeMarkers.splice(ptIdx, 1);
            nodeDelMarkers.splice(ptIdx, 1);
            dragBinds.splice(ptIdx, 1)[0]?.cleanup();

            if (points.length === 2 && nodeDelMarkers.length === 2) {
              const lastDelMarker = nodeDelMarkers[1]!;
              lastDelMarker.off("click");
              attachDelClick(lastDelMarker, deleteMeasurement);
              bindOpenOverlay(lastDelMarker, openOverlay);
              const iconEl = lastDelMarker.getElement();
              if (iconEl) iconEl.title = mgr.translate("delete_all");
            }

            finalPoly.setLatLngs(points);
            relabel();
            onUpdate(points);
          },
    );
    nodeDelMarkers.push(delMarker);

    bindOpenOverlay(delMarker, openOverlay);

    const findPtIdx = () => findPointIndex(points, node.getLatLng());

    let db;
    if (isFirst) {
      // The solid start point translates the whole distance (like the circle
      // center / polygon centroid); hollow nodes reshape instead.
      db = bindNodeDrag(node, delMarker, mgr.map, {
        onDrag: (latlng: L.LatLng) => {
          const origin = node.getLatLng(); // still the old pos (onDrag runs first)
          const dLat = latlng.lat - origin.lat;
          const dLng = latlng.lng - origin.lng;
          for (let i = 0; i < points.length; i++) {
            points[i] = L.latLng(points[i].lat + dLat, points[i].lng + dLng);
          }
          finalPoly.setLatLngs(points);
          nodeMarkers.forEach((m, i) => m.setLatLng(points[i]));
          nodeDelMarkers.forEach((d, i) => d.setLatLng(points[i]));
          relabel();
        },
        onEnd: () => {
          markDragSyntheticClick();
          onUpdate(points);
        },
      });
    } else {
      db = bindNodeDrag(node, delMarker, mgr.map, {
        onDrag: (latlng: L.LatLng) => {
          const pIdx = findPtIdx();
          if (pIdx === -1) return;
          points[pIdx] = latlng;
          finalPoly.setLatLngs(points);
          relabel();
        },
        onEnd: (latlng: L.LatLng) => {
          markDragSyntheticClick();
          const pIdx = findPtIdx();
          if (pIdx === -1) return;
          points[pIdx] = latlng;
          onUpdate(points);
        },
      });
    }
    dragBinds.push(db);
  });

  finalPoly.on("click", openOverlay);
  nodeMarkers.forEach(m => m.on("click", openOverlay));
  segLabels.forEach(l => l.on("click", openOverlay));

  resortLayers(layers, nodeMarkers, nodeDelMarkers, segLabels);
  // Z-order sorting re-adds leaves; replay the filter so a hidden measurement
  // does not pop back onto the map.
  mgr.refreshItemVisibility(id);
};

export { attachDistanceUi };
