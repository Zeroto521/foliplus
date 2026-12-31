// control/MeasureControl/ui/polygon — polygon measurement UI
// MeasureControl polygon UI — finalized polygon edit bindings: nodes, segment labels, centroid, drag, overlay, delete.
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
import { toggleDelIcon } from "#core/leaflet/index.js";
import { stopEvent } from "#platform/dom.js";

/** Options for attachPolygonUi. */
interface PolygonAttachOptions {
  layers: LayersHandle;
  finalPoly: L.Polygon;
  nodeMarkers: L.CircleMarker[];
  segLabels: L.Marker[];
  onDelete: () => void;
  onUpdate: () => void;
  points: L.LatLng[];
  area: number;
  /** Measurement id — groups this measurement's edit registrations. */
  id: string;
}

const attachPolygonUi = (mgr: MeasureManager, opts: PolygonAttachOptions): void => {
  const {
    layers,
    finalPoly,
    nodeMarkers,
    segLabels,
    onDelete,
    onUpdate,
    points,
    area: initArea,
    id,
  } = opts;
  const nodeDelMarkers: L.Marker[] = [];
  const dragBinds: DragBind[] = [];
  // Mutable slot, overwritten by registerEditDragToggle() below — the empty
  // default keeps disposal safe before that wiring runs.
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- mutable slot default
  let unregisterDragToggle: () => void = () => {};
  // Definite assignment: rebuildCentroid(initArea) runs synchronously below
  // before any callback can fire, so these are non-null in practice.
  let centroidDot!: L.CircleMarker;
  let centroidLabel!: L.Marker;
  let centroidDelMarker!: L.Marker;
  // The initial labels arrive from the drawing mode; relabel() re-issues the
  // registrations when a drag or node delete recreates the markers.
  let unregisterSegLabels = bindSegmentLabels(mgr, segLabels);
  // Mutable slot, overwritten by the centroid registration below.
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- mutable slot default
  let unregisterCentroid: () => void = () => {};

  const lifecycle = attachDelLifecycle(mgr, layers, nodeDelMarkers, {
    id,
    onOpen: () => {
      nodeDelMarkers.forEach(m => toggleDelIcon(m, true));
      toggleDelIcon(centroidDelMarker, true);
    },
    onEmpty: () => {
      nodeDelMarkers.forEach(m => toggleDelIcon(m, false));
      toggleDelIcon(centroidDelMarker, false);
    },
    dispose: () => {
      dragBinds.forEach(db => db.cleanup());
      unregisterSegLabels();
      unregisterCentroid();
      unregisterDragToggle();
    },
    removeLayers: () => {
      layers.removeLayer(finalPoly, ...nodeMarkers, ...segLabels, ...nodeDelMarkers);
      layers.removeLayer(centroidDot);
      layers.removeLayer(centroidLabel);
      layers.removeLayer(centroidDelMarker);
    },
    onDelete,
  });
  const deleteMeasurement = lifecycle.delete;
  const openOverlay = lifecycle.open;

  const relabel = () => {
    const area = Util.area(points);
    Util.setLabelText(centroidLabel, Util.formatArea(area));
    const replacedLabels = segLabels.slice();
    segLabels.forEach(l => layers.removeLayer(l));
    segLabels.length = 0;
    const n = points.length;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const mid = Util.midpoint(points[i], points[next]);
      const label = layers.addLayer(
        L.marker([mid.lat, mid.lng], {
          icon: Util.buildMidLabelDivIcon(
            Util.formatDistance(Util.distance(points[i], points[next])),
          ),
        }),
        CONST.PANES.LABEL,
      ) as L.Marker;
      segLabels.push(label);
      label.on("click", openOverlay);
    }
    unregisterSegLabels();
    unregisterSegLabels = bindSegmentLabels(mgr, segLabels);
    // Rebuilt labels are new leaves: drop the replaced ones and hand the new
    // ones to the visibility set, so neither a later show replay resurrects
    // the detached labels nor a filtered measurement repaints them.
    mgr.removeItemLeaves(id, replacedLabels);
    mgr.addItemLeaves(id, segLabels);
    const centroid = Util.vertexMean(points);
    centroidDot.setLatLng(centroid);
    centroidLabel.setLatLng(centroid);
    centroidDelMarker.setLatLng(centroid);
  };

  const rebuildCentroid = (currentArea?: number) => {
    const area = currentArea !== undefined ? currentArea : initArea;
    const centroid = Util.vertexMean(points);
    // The centroid dot is a CircleMarker (SVG path) in the node pane —
    // same approach as the circle center. The node pane paints above the
    // graph pane by pane z-index, so the dot always covers the fill.
    // The centroid label lives in the label pane (z = graph + 2), which
    // paints above the node pane. Segment labels (also in the label pane)
    // sit at z = Y; after zoom `sortLayers` re-sorts by Y, so the label's
    // offset (2000) keeps it above its own segment labels.
    centroidDot = layers.addLayer(
      Util.buildNode(centroid, Util.nodeClass("solid")),
      CONST.PANES.NODE,
    ) as L.CircleMarker;
    centroidLabel = layers.addLayer(
      L.marker(centroid, {
        icon: Util.buildLabelDivIcon(
          Util.formatArea(area),
          CONST.LABEL.CENTROID_ANCHOR as [number, number],
        ),
        zIndexOffset: CONST.LABEL.CENTROID_Z_OFFSET,
        interactive: false,
      }),
      CONST.PANES.LABEL,
    ) as L.Marker;
    unregisterCentroid = mgr.registerLabel(
      centroidLabel,
      CONST.LABEL_PRIORITY_BY_ROLE.CENTROID,
    );
    centroidDelMarker = mountMeasureDelIcon(
      layers,
      centroid,
      { title: mgr.translate("delete_all") },
      deleteMeasurement,
    );
  };

  // Drag is gated by edit mode (not the overlay), so nodes are draggable as
  // soon as edit mode is on — no click-first required.
  unregisterDragToggle = mgr.registerEditDragToggle(
    enabled => dragBinds.forEach(db => db.setEnabled(enabled)),
    id,
  );

  finalPoly.on("click", openOverlay);
  nodeMarkers.forEach(m => m.on("click", openOverlay));
  segLabels.forEach(l => l.on("click", openOverlay));

  rebuildCentroid(initArea);
  // The centroid overlay is added after the mode's registration pass; register
  // it now so the filter owns it like every other leaf of this measurement.
  mgr.addItemLeaves(id, [centroidDot, centroidLabel, centroidDelMarker]);
  centroidDot.on("click", openOverlay);
  centroidDelMarker.on("click", openOverlay);

  nodeMarkers.forEach(node => {
    const is3pt = points.length === 3;
    const delMarker = mountMeasureDelIcon(
      layers,
      node.getLatLng(),
      { title: is3pt ? mgr.translate("delete_all") : mgr.translate("delete_node") },
      is3pt
        ? deleteMeasurement
        : () => {
            const latlng = node.getLatLng();
            const ptIdx = findPointIndex(points, latlng);
            if (ptIdx === -1) return;
            points.splice(ptIdx, 1);
            layers.removeLayer(node, delMarker);
            mgr.removeItemLeaves(id, [node, delMarker]);
            nodeMarkers.splice(ptIdx, 1);
            nodeDelMarkers.splice(ptIdx, 1);
            dragBinds.splice(ptIdx, 1)[0]?.cleanup();

            if (points.length === 3) {
              nodeDelMarkers.forEach(d => {
                d.off("click");
                d.on("click", (event: L.LeafletMouseEvent) => {
                  const t = Util.getEventTarget(event);
                  if (t?.closest?.(CONST.SEL.DEL_ICON)) {
                    stopEvent(event);
                    deleteMeasurement();
                  } else openOverlay(event);
                });
                const iconEl = d.getElement();
                if (iconEl) iconEl.title = mgr.translate("delete_all");
              });
            }

            finalPoly.setLatLngs(points);
            relabel();
            if (onUpdate) {
              opts.area = Util.area(points);
              onUpdate();
            }
          },
    );
    nodeDelMarkers.push(delMarker);

    bindOpenOverlay(delMarker, openOverlay);

    const findPtIdx = () => findPointIndex(points, node.getLatLng());
    const db = bindNodeDrag(node, delMarker, mgr.map, {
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
        if (onUpdate) {
          opts.area = Util.area(points);
          onUpdate();
        }
      },
    });
    dragBinds.push(db);
  });

  // Dragging the centroid translates the whole polygon (mirrors the circle
  // center drag). Pushed AFTER the node binds so dragBinds[i] lines up with
  // nodeMarkers[i] — the node-delete handler splices by node index.
  dragBinds.push(
    bindNodeDrag(centroidDot!, centroidDelMarker, mgr.map, {
      onDrag: (latlng: L.LatLng) => {
        const dx = latlng.lng - centroidDot!.getLatLng().lng;
        const dy = latlng.lat - centroidDot!.getLatLng().lat;
        points.forEach((p, i) => {
          p.lat += dy;
          p.lng += dx;
          nodeMarkers[i]?.setLatLng(p);
          nodeDelMarkers[i]?.setLatLng(p);
        });
        finalPoly.setLatLngs(points);
        relabel();
      },
      onEnd: () => {
        markDragSyntheticClick();
        if (onUpdate) {
          opts.area = Util.area(points);
          onUpdate();
        }
      },
    }),
  );

  resortLayers(layers, nodeMarkers, nodeDelMarkers, segLabels);
  // Z-order sorting re-adds leaves; replay the filter so a hidden measurement
  // does not pop back onto the map.
  mgr.refreshItemVisibility(id);
};

export { attachPolygonUi };
