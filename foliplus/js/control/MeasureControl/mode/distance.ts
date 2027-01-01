// control/MeasureControl/mode/distance — distance mode: click to place nodes, double-click to finish, one label per segment.
import * as CONST from "../const.js";
import type { MeasureManager } from "../manager/index.js";
import { attachDistanceUi } from "../ui/index.js";
import * as Util from "../util.js";
import { PreviewMode } from "./base.js";
import {
  type MapEventHandlers,
  bindMapEvents,
  unbindMapEvents,
} from "#core/leaflet/index.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { stopEvent } from "#platform/dom.js";

// ==================== Distance Mode ====================
/** Distance measurement mode. Click to place nodes, double-click/context to finish. */
class DistanceMode extends PreviewMode {
  static TYPE = CONST.MEASURE_MODE.DISTANCE;
  static NAME_LABEL = "Distance Measurement";
  static NAME_LABEL_KEY = "name_distance";

  static restore(mgr: MeasureManager, data: MeasureData) {
    const points = Util.pointsToLatLngs(data.points!);
    const finalPoly = mgr.layers.addLayer(
      L.polyline(points, {
        className: Util.pathClass(CONST.CLASSES.PATH_SOLID),
        interactive: true,
      }),
    ) as L.Polyline;

    const nodeMarkers: L.CircleMarker[] = [];
    points.forEach((pt: L.LatLng, i: number) => {
      const node = mgr.layers.addLayer(
        Util.buildNode(pt, i === 0 ? Util.nodeClass("solid") : undefined),
        CONST.PANES.NODE,
      ) as L.CircleMarker;
      node.bringToFront();
      nodeMarkers.push(node);
    });

    const segLabels: L.Marker[] = [];
    if (data.segments) {
      let accTotal = 0;
      data.segments.forEach((seg, i: number) => {
        accTotal += seg.distance;
        const prev = points[i];
        const cur = points[i + 1] || { lat: seg.lat, lng: seg.lng };
        if (!prev || !cur) return;
        const mid = Util.midpoint(prev, cur);
        const label = mgr.layers.addLayer(
          L.marker([mid.lat, mid.lng], {
            icon: Util.buildMidLabelDivIcon(
              Util.formatSegmentLabel(mgr, prev, cur, accTotal),
            ),
          }),
          CONST.PANES.LABEL,
        ) as L.Marker;
        segLabels.push(label);
      });
    }

    mgr.registerItemLayers(data.id!, [finalPoly, ...nodeMarkers, ...segLabels]);
    attachDistanceUi(mgr, {
      layers: mgr.layers,
      finalPoly,
      nodeMarkers,
      segLabels,
      points,
      id: data.id!,
      onDelete: () => mgr.store.remove(data.id!),
      onUpdate: () => {
        const { segments, totalDistance } = Util.recalculateSegments(points);
        mgr.store.update(data.id!, {
          points: points.map(p => ({ lng: p.lng, lat: p.lat })),
          segments,
          totalDistance,
        });
      },
    });
  }

  start() {
    const points: L.LatLng[] = [];
    let total = 0;
    const poly = this.addPreview(
      L.polyline([], {
        className: Util.pathClass(CONST.CLASSES.PATH_DASHED),
        interactive: false,
      }),
    );
    const nodeMarkers: L.CircleMarker[] = [];
    const segLabels: L.Marker[] = [];
    const previewLine = this.addPreview(
      L.polyline([], {
        className: Util.pathClass(CONST.CLASSES.PATH_PREVIEW),
        interactive: false,
      }),
    );
    // The cursor dot is the same hollow node as the circle mode's radius
    // endpoint — it has no meaning before the first point is placed. Created
    // via `moveCursorNode`, which recreates the node on every frame so the
    // attach order keeps the node newest (see PreviewMode.moveCursorNode).
    const finalPoly = this.layers.addLayer(
      L.polyline([], {
        className: Util.pathClass(CONST.CLASSES.PATH_SOLID),
        interactive: true,
      }),
    ) as L.Polyline;
    let previewDistLabel: L.Marker | null = null;

    this.modeCleanup = () => {
      unbindMapEvents(this.map, distEvents);
      this.layers.removeLayer(previewLine);
      this.clearCursorNode();
      if (previewDistLabel) {
        this.layers.removeLayer(previewDistLabel);
        previewDistLabel = null;
      }
      this.layers.removeLayer(poly);
      this.layers.removeLayer(finalPoly);
      nodeMarkers.forEach(m => this.layers.removeLayer(m));
      segLabels.forEach(l => this.layers.removeLayer(l));
    };

    const finishDist = () => {
      if (this.isFinished) return;
      if (points.length < 2) {
        this.cleanup();
        this.manager.clearActiveMode();
        return;
      }
      this.isFinished = true;
      this.layers.removeLayer(poly);
      finalPoly.setLatLngs(points);

      Util.animateDashSweep(finalPoly.getElement() as SVGElement);

      // Save measurement data
      const distId = this.nextMeasurementId();
      const segments = points.slice(1).map((p, i) => ({
        lng: p.lng,
        lat: p.lat,
        distance: Util.distance(points[i], points[i + 1]),
        bearing: Util.bearing(points[i], points[i + 1]),
      }));
      this.manager.store.add({
        id: distId,
        type: this.type,
        points: points.map(p => ({ lng: p.lng, lat: p.lat })),
        segments,
        totalDistance: total,
      });

      // Format last label
      if (segLabels.length > 0) {
        const lastPt = points[points.length - 1];
        const prevPt = points[points.length - 2];
        const mid = Util.midpoint(prevPt, lastPt);
        segLabels[segLabels.length - 1].setLatLng([mid.lat, mid.lng]);
        segLabels[segLabels.length - 1].setIcon(
          Util.buildMidLabelDivIcon(
            Util.formatSegmentLabel(this.manager, prevPt, lastPt, total),
          ),
        );
      }

      this.manager.registerItemLayers(distId, [
        finalPoly,
        ...nodeMarkers,
        ...segLabels,
      ]);
      // Attach toggle/delete UI (shared with restoreDistance). It self-registers
      // its dispose via registerFinalized, so clearAll/destroy can unbind it.
      attachDistanceUi(this.manager, {
        layers: this.layers,
        finalPoly,
        nodeMarkers,
        segLabels,
        points,
        id: distId,
        onDelete: () => {
          this.manager.store.remove(distId);
        },
        onUpdate: () => {
          const { segments: updatedSegs, totalDistance } =
            Util.recalculateSegments(points);
          this.manager.store.update(distId, {
            points: points.map(p => ({ lng: p.lng, lat: p.lat })),
            segments: updatedSegs,
            totalDistance,
          });
        },
      });
      // The drawing-phase cleanup (set in start()) would remove the finalized
      // polyline/nodes, so replace it with a no-op.
      // eslint-disable-next-line @typescript-eslint/no-empty-function -- neutralizes the drawing-phase cleanup
      this.modeCleanup = () => {};

      // Cleanup drawing mode
      unbindMapEvents(this.map, distEvents);
      this.layers.removeLayer(previewLine);
      this.clearCursorNode();
      if (previewDistLabel) {
        this.layers.removeLayer(previewDistLabel);
        previewDistLabel = null;
      }
      this.manager.clearActiveMode();
    };
    // Escape with a complete in-flight distance (>=2 points) commits it rather
    // than discarding it; sparse geometry (0-1 points) returns false so the
    // caller discards it and drops the empty row.
    this.finishOnExit = () => {
      if (this.isFinished) return false;
      if (points.length < 2) return false;
      finishDist();
      return true;
    };

    const onDistMove = (event: L.LeafletMouseEvent) => {
      if (points.length === 0) return;
      previewLine.setLatLngs([points[points.length - 1], event.latlng]);
      this.moveCursorNode(event.latlng);
      const seg = Util.distance(points[points.length - 1], event.latlng);
      const showDist = total + seg;
      const lastPt = points[points.length - 1];
      const mid = Util.midpoint(lastPt, event.latlng);
      const labelText = Util.formatSegmentLabel(
        this.manager,
        lastPt,
        event.latlng,
        showDist,
      );
      previewDistLabel = this.updateOrCreateLabel(
        previewDistLabel,
        mid,
        labelText,
        Util.buildMidLabelDivIcon,
      );
    };

    const onDistClick = (event: L.LeafletMouseEvent) => {
      if (this.manager.currentMode !== this.type) return;
      if (
        points.some(
          (p: L.LatLng) => p.lat === event.latlng.lat && p.lng === event.latlng.lng,
        )
      ) {
        return;
      }
      L.DomEvent.stopPropagation(event);
      points.push(event.latlng);
      if (previewDistLabel) {
        this.layers.removeLayer(previewDistLabel);
        previewDistLabel = null;
      }
      poly.addLatLng(event.latlng);

      const marker = this.layers.addLayer(
        Util.buildNode(
          event.latlng,
          points.length === 1 ? Util.nodeClass("solid") : undefined,
        ),
        CONST.PANES.NODE,
      ) as L.CircleMarker;
      marker.bringToFront();
      nodeMarkers.push(marker);

      marker.on("click", (clickEvent: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(clickEvent);
        if (points.length < 2) return;
        if (marker === nodeMarkers[nodeMarkers.length - 1]) finishDist();
      });

      if (points.length > 1) {
        const seg = Util.distance(points[points.length - 2], points[points.length - 1]);
        total += seg;

        const mid = Util.midpoint(points[points.length - 2], points[points.length - 1]);

        if (segLabels.length > 0 && points.length >= 3) {
          const prevLabel = segLabels[segLabels.length - 1];
          const prevSeg = Util.distance(
            points[points.length - 3],
            points[points.length - 2],
          );
          prevLabel.setIcon(
            Util.buildMidLabelDivIcon(
              Util.formatSegmentLabel(
                this.manager,
                points[points.length - 3],
                points[points.length - 2],
                prevSeg,
              ),
            ),
          );
        }

        const label = this.layers.addLayer(
          L.marker([mid.lat, mid.lng], {
            icon: Util.buildMidLabelDivIcon(
              Util.formatSegmentLabel(
                this.manager,
                points[points.length - 2],
                points[points.length - 1],
                total,
              ),
            ),
          }),
          CONST.PANES.LABEL,
        ) as L.Marker;
        segLabels.push(label);
      }
    };

    const onDistDbl = (event: L.LeafletMouseEvent) => {
      stopEvent(event);
      finishDist();
    };
    const onDistContext = (event: L.LeafletMouseEvent) => {
      stopEvent(event);
      finishDist();
    };

    const distEvents = [
      ["preclick", onDistClick],
      ["click", onDistClick],
      ["dblclick", onDistDbl],
      ["contextmenu", onDistContext],
      ["mousemove", onDistMove],
    ] as MapEventHandlers;
    bindMapEvents(this.map, distEvents);
  }

  /** GeoJSON feature for a distance polyline — properties carry id, totalDistance and segments. */
  static toGeoFeature(
    env: Pick<ControlEnv, "log" | "_">,
    data: MeasureData,
  ): GeoJSON.Feature {
    return {
      type: CONST.GEOJSON.FEATURE,
      properties: {
        id: data.id,
        type: this.TYPE,
        name: this.getNameLabel(env),
        totalDistance: data.totalDistance ?? 0,
        segments: data.segments ?? [],
      },
      geometry: {
        type: CONST.GEOJSON.LINE_STRING,
        coordinates: data.points?.map(p => [p.lng, p.lat]) ?? [],
      },
    };
  }
}

export { DistanceMode };
