// control/MeasureControl/mode/polygon — polygon area mode: click to place nodes, close on the first or last node, area label at the centroid.
import * as CONST from "../const.js";
import type { MeasureManager } from "../manager/index.js";
import { attachPolygonUi } from "../ui/index.js";
import * as Util from "../util.js";
import { PreviewMode } from "./base.js";
import {
  type MapEventHandlers,
  bindMapEvents,
  unbindMapEvents,
} from "#core/leaflet/index.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { stopEvent } from "#platform/dom.js";

// ==================== Polygon Area Mode ====================
/** Polygon area measurement mode. Click to place nodes, closes on first/last node click. */
class PolygonMode extends PreviewMode {
  static TYPE = CONST.MEASURE_MODE.POLYGON;
  static NAME_LABEL = "Area Measurement";
  static NAME_LABEL_KEY = "name_polygon";

  /** Rebuild a persisted polygon measurement.
   *  @param {MeasureManager} mgr - MeasureManager instance.
   *  @param {Object} data - Persisted measurement data. */
  static restore(mgr: MeasureManager, data: MeasureData) {
    const points = Util.pointsToLatLngs(data.points!);
    const finalPoly = mgr.layers.addLayer(
      L.polygon(points, {
        className: `${Util.pathClass(CONST.CLASSES.PATH_SOLID)} ${CONST.CLASSES.SHAPE_FILL}`,
        interactive: true,
      }),
    ) as L.Polygon; // addLayer ret val narrowed

    const nodeMarkers: L.CircleMarker[] = [];
    points.forEach((pt: L.LatLng) => {
      const node = mgr.layers.addLayer(
        Util.buildNode(pt),
        CONST.PANES.NODE,
      ) as L.CircleMarker;
      node.bringToFront();
      nodeMarkers.push(node);
    });

    const segLabels: L.Marker[] = [];
    if (data.segments) {
      data.segments.forEach((seg, i: number) => {
        const prev = points[i];
        const cur = points[i + 1] || { lat: seg.lat, lng: seg.lng };
        if (!prev || !cur) return;
        const mid = Util.midpoint(prev, cur);
        const label = mgr.layers.addLayer(
          L.marker([mid.lat, mid.lng], {
            icon: Util.buildMidLabelDivIcon(Util.formatDistance(seg.distance)),
          }),
          CONST.PANES.LABEL,
        ) as L.Marker;
        segLabels.push(label);
      });
    }

    mgr.registerItemLayers(data.id!, [finalPoly, ...nodeMarkers, ...segLabels]);
    attachPolygonUi(mgr, {
      layers: mgr.layers,
      finalPoly,
      nodeMarkers,
      segLabels,
      points,
      area: data.area ?? 0,
      id: data.id!,
      onDelete: () => mgr.store.remove(data.id!),
      onUpdate: () => {
        const newArea = Util.area(points);
        const { segments } = Util.recalculateSegments(points);
        segments.push({
          lng: points[0].lng,
          lat: points[0].lat,
          distance: Util.distance(points[points.length - 1], points[0]),
          bearing: Util.bearing(points[points.length - 1], points[0]),
        });
        const centroid = Util.vertexMean(points);
        mgr.store.update(data.id!, {
          points: points.map((p: L.LatLng) => ({ lng: p.lng, lat: p.lat })),
          segments,
          area: newArea,
          center: { lng: centroid.lng, lat: centroid.lat },
        });
      },
    });
  }

  start() {
    const points: L.LatLng[] = [];
    const poly = this.addPreview(
      L.polyline([], {
        className: Util.pathClass(CONST.CLASSES.PATH_PREVIEW),
        interactive: false,
      }),
    );
    const confirmedPoly = this.addPreview(
      L.polyline([], {
        className: Util.pathClass(CONST.CLASSES.PATH_DASHED),
        interactive: false,
      }),
    );
    const previewPoly = this.addPreview(
      L.polygon([], {
        className: `${Util.pathClass(CONST.CLASSES.PATH_PREVIEW)} ${CONST.CLASSES.SHAPE_FILL}`,
        interactive: false,
      }),
    );
    // The cursor dot is the same hollow node as the circle mode's radius
    // endpoint — it has no meaning before the first point. Created via
    // `moveCursorNode`, which recreates it every frame so attach order keeps
    // the node newest (see PreviewMode.moveCursorNode).
    const nodeMarkers: L.CircleMarker[] = [];
    const segLabels: L.Marker[] = [];
    const finalPoly = this.layers.addLayer(
      L.polygon([], {
        className: `${Util.pathClass(CONST.CLASSES.PATH_SOLID)} ${CONST.CLASSES.SHAPE_FILL}`,
        interactive: true,
      }),
    ) as L.Polygon;
    let previewDistLabel: L.Marker | null = null;

    this.modeCleanup = () => {
      unbindMapEvents(this.map, polyEvents);
      this.layers.removeLayer(previewPoly);
      this.layers.removeLayer(poly);
      this.layers.removeLayer(confirmedPoly);
      this.layers.removeLayer(finalPoly);
      this.clearCursorNode();
      if (previewDistLabel) {
        this.layers.removeLayer(previewDistLabel);
        previewDistLabel = null;
      }
      nodeMarkers.forEach(m => this.layers.removeLayer(m));
      segLabels.forEach(l => this.layers.removeLayer(l));
    };

    const finishPoly = () => {
      if (this.isFinished) return;
      if (points.length < 3) {
        this.cleanup();
        this.manager.clearActiveMode();
        return;
      }
      this.isFinished = true;
      this.layers.removeLayer(poly);
      this.layers.removeLayer(previewPoly);
      finalPoly.setLatLngs(points);

      Util.animateDashSweep(finalPoly.getElement() as SVGElement);

      // Recalculate area
      const area = Util.area(points);

      // Save measurement data
      const polyId = this.nextMeasurementId();
      const segments = points.slice(1).map((p, i) => ({
        lng: p.lng,
        lat: p.lat,
        distance: Util.distance(points[i], points[i + 1]),
        bearing: Util.bearing(points[i], points[i + 1]),
      }));
      // Add closing segment
      const lastSeg = {
        lng: points[0].lng,
        lat: points[0].lat,
        distance: Util.distance(points[points.length - 1], points[0]),
        bearing: Util.bearing(points[points.length - 1], points[0]),
      };
      segments.push(lastSeg);
      const centroid = Util.vertexMean(points);
      this.manager.store.add({
        id: polyId,
        type: this.type,
        points: points.map(p => ({ lng: p.lng, lat: p.lat })),
        segments,
        area,
        center: { lng: centroid.lng, lat: centroid.lat },
      });

      // Add closing segment label
      const lastPt = points[points.length - 1];
      const firstPt = points[0];
      const closeMid = Util.midpoint(lastPt, firstPt);
      const closeLabel = this.layers.addLayer(
        L.marker([closeMid.lat, closeMid.lng], {
          icon: Util.buildMidLabelDivIcon(Util.formatDistance(lastSeg.distance)),
        }),
        CONST.PANES.LABEL,
      );
      segLabels.push(closeLabel as L.Marker);

      // Format last open segment label (if it exists)
      if (segLabels.length > 1) {
        segLabels[segLabels.length - 2].setIcon(
          Util.buildMidLabelDivIcon(
            Util.formatDistance(segments[segments.length - 2].distance),
          ),
        );
      }

      this.manager.registerItemLayers(polyId, [
        finalPoly,
        ...nodeMarkers,
        ...segLabels,
      ]);
      // Attach toggle/delete UI (shared with restorePolygon). It self-registers
      // its dispose via registerFinalized, so clearAll/destroy can unbind it.
      attachPolygonUi(this.manager, {
        layers: this.layers,
        finalPoly,
        nodeMarkers,
        segLabels,
        points,
        area,
        id: polyId,
        onDelete: () => {
          this.manager.store.remove(polyId);
        },
        onUpdate: () => {
          const { segments: updatedSegs } = Util.recalculateSegments(points);
          // Add closing segment
          const n = points.length;
          updatedSegs.push({
            lng: points[0].lng,
            lat: points[0].lat,
            distance: Util.distance(points[n - 1], points[0]),
            bearing: Util.bearing(points[n - 1], points[0]),
          });
          const newCentroid = Util.vertexMean(points);
          this.manager.store.update(polyId, {
            points: points.map(p => ({ lng: p.lng, lat: p.lat })),
            segments: updatedSegs,
            area: Util.area(points),
            center: { lng: newCentroid.lng, lat: newCentroid.lat },
          });
        },
      });
      // Restore the drawing-phase teardown (it was replaced with a no-op that
      // leaked the finalized polygon/nodes on an Escape cancel): clear the
      // in-flight previews, but leave finalPoly / nodeMarkers / segLabels — they
      // belong to this measurement's registerItemLayers entry, not to the drawing
      // phase. Keeping them keeps the measure row's content non-empty, so the
      // content-driven shouldUnregister() in LayerFactory retains the row when
      // clearActiveMode hands the surface back via unregister().
      this.modeCleanup = () => {
        unbindMapEvents(this.map, polyEvents);
        this.layers.removeLayer(previewPoly);
        this.layers.removeLayer(confirmedPoly);
        this.clearCursorNode();
        if (previewDistLabel) {
          this.layers.removeLayer(previewDistLabel);
          previewDistLabel = null;
        }
        this.layers.removeLayer(poly);
      };
      // Run the in-flight teardown now (it only clears the previews + cursor
      // node), so the finalized leaves left on the surface are the row's
      // content when clearActiveMode hands it back to the factory.
      this.modeCleanup();
      // The finish path ends the mode, matching distance: a committed polygon
      // leaves measuring mode so the measuring cursor and the high-priority
      // Escape do not linger after the row is finalized.
      this.manager.clearActiveMode();
    };
    // Escape with a complete in-flight polygon (>=3 points) commits it rather
    // than discarding it; sparse geometry returns false so the caller discards
    // it and drops the empty row.
    this.finishOnExit = () => {
      if (this.isFinished) return false;
      if (points.length < 3) return false;
      finishPoly();
      return true;
    };

    const onPolyMove = (event: L.LeafletMouseEvent) => {
      if (points.length === 0) return;
      const allPts = [...points, event.latlng];
      previewPoly.setLatLngs(allPts);
      this.moveCursorNode(event.latlng);
      confirmedPoly.setLatLngs(points);
      poly.setLatLngs([points[points.length - 1], event.latlng]);
      const seg = Util.distance(points[points.length - 1], event.latlng);
      const lastPt = points[points.length - 1];
      const mid = Util.midpoint(lastPt, event.latlng);
      const labelText = Util.formatDistance(seg);
      previewDistLabel = this.updateOrCreateLabel(
        previewDistLabel,
        mid,
        labelText,
        Util.buildMidLabelDivIcon,
      );
    };

    const onPolyClick = (event: L.LeafletMouseEvent) => {
      if (this.manager.currentMode !== this.type) return;
      // Skip if click is on an existing node marker — the marker's own click
      // handler (registered below) will handle finishing. Without this guard,
      // the map click fires before the marker handler and pushes a duplicate point,
      // creating an extra label at the node position with distance 0.
      if (points.some(p => p.lat === event.latlng.lat && p.lng === event.latlng.lng)) {
        return;
      }
      // Stop Leaflet propagation so clicking a data layer while drawing does
      // not also trigger the data layer's own click handler.
      L.DomEvent.stopPropagation(event);
      points.push(event.latlng);
      if (previewDistLabel) {
        this.layers.removeLayer(previewDistLabel);
        previewDistLabel = null;
      }
      confirmedPoly.setLatLngs(points);
      previewPoly.setLatLngs(points);
      poly.setLatLngs([points[points.length - 1], event.latlng]);

      const marker = this.layers.addLayer(
        Util.buildNode(event.latlng),
        CONST.PANES.NODE,
      ) as L.CircleMarker;
      marker.bringToFront();
      nodeMarkers.push(marker);

      marker.on("click", (clickEvent: L.LeafletMouseEvent) => {
        // Clicking an existing node must not propagate to the map click
        // handler, which would push a duplicate point and create an
        // overlapping label (e.g. re-clicking the 2nd point of a 2-point
        // Polygon creates a duplicate + "0 m" label that overlaps with
        // the closing segment label).
        L.DomEvent.stopPropagation(clickEvent);
        if (points.length < 3) return;
        // Click first or last point → finish
        if (
          marker === nodeMarkers[0] ||
          marker === nodeMarkers[nodeMarkers.length - 1]
        ) {
          finishPoly();
        }
      });

      if (points.length > 1) {
        const seg = Util.distance(points[points.length - 2], points[points.length - 1]);

        if (segLabels.length > 0 && points.length >= 3) {
          const prevLabel = segLabels[segLabels.length - 1];
          const prevSeg = Util.distance(
            points[points.length - 3],
            points[points.length - 2],
          );
          prevLabel.setIcon(Util.buildMidLabelDivIcon(Util.formatDistance(prevSeg)));
        }

        const mid = Util.midpoint(points[points.length - 2], points[points.length - 1]);
        const label = this.layers.addLayer(
          L.marker([mid.lat, mid.lng], {
            icon: Util.buildMidLabelDivIcon(Util.formatDistance(seg)),
          }),
          CONST.PANES.LABEL,
        ) as L.Marker;
        segLabels.push(label);
      }
    };

    const onPolyDbl = (event: L.LeafletMouseEvent) => {
      stopEvent(event);
      finishPoly();
    };
    const onPolyContext = (event: L.LeafletMouseEvent) => {
      stopEvent(event);
      finishPoly();
    };

    const polyEvents = [
      ["preclick", onPolyClick],
      ["click", onPolyClick],
      ["dblclick", onPolyDbl],
      ["contextmenu", onPolyContext],
      ["mousemove", onPolyMove],
    ] as MapEventHandlers;
    bindMapEvents(this.map, polyEvents);
  }

  /** GeoJSON feature for a polygon — properties carry id, area, segments and
   *   the persisted centroid (center). */
  static toGeoFeature(
    env: Pick<ControlEnv, "log" | "_">,
    data: MeasureData,
  ): GeoJSON.Feature {
    const coords = data.points?.map(p => [p.lng, p.lat]) ?? [];
    if (coords.length > 1) coords.push(coords[0]);
    return {
      type: CONST.GEOJSON.FEATURE satisfies CONST.GeojsonType,
      properties: {
        id: data.id,
        type: this.TYPE,
        name: this.getNameLabel(env),
        area: data.area ?? 0,
        segments: data.segments ?? [],
        // Centroid persisted on finish; absent only for data created before
        // center was introduced — intentionally not recomputed here.
        center: data.center,
      },
      geometry: { type: CONST.GEOJSON.POLYGON, coordinates: [coords] },
    };
  }
}

export { PolygonMode };
