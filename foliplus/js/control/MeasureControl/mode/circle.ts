// control/MeasureControl/mode/circle — circle radius mode: click the center then the edge, then keep the radius label editable.
import * as CONST from "../const.js";
import type { MeasureManager } from "../manager/index.js";
import { attachCircleUi } from "../ui/index.js";
import * as Util from "../util.js";
import { PreviewMode, mountMeasureDelIcon } from "./base.js";
import {
  type MapEventHandlers,
  bindMapEvents,
  unbindMapEvents,
} from "#core/leaflet/index.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { stopEvent } from "#platform/dom.js";

interface CirclePreviews {
  center: L.CircleMarker | null;
  circle: L.Circle | null;
  line: L.Polyline | null;
  node: L.CircleMarker | null;
  label: L.Marker | null;
}

// ==================== Circle Mode ====================
/** Circle radius measurement mode. Click center, then click edge. */
class CircleMode extends PreviewMode {
  static TYPE = CONST.MEASURE_MODE.CIRCLE;
  static NAME_LABEL = "Circle Measurement";
  static NAME_LABEL_KEY = "name_circle";

  /** Rebuild a persisted circle measurement.
   *  @param {MeasureManager} mgr - MeasureManager instance.
   *  @param {Object} data - Persisted measurement data. */
  static restore(mgr: MeasureManager, data: MeasureData) {
    const centerLatLng = L.latLng(data.center!.lat, data.center!.lng);
    const targetLatLng = L.latLng(data.target!.lat, data.target!.lng);
    const radius = data.radius ?? 0;

    const circle = mgr.layers.addLayer(
      L.circle(centerLatLng, {
        radius,
        className: `${Util.pathClass(CONST.CLASSES.PATH_SOLID)} ${CONST.CLASSES.SHAPE_FILL}`,
        interactive: true,
      }),
    ) as L.Circle;
    const radiusLine = mgr.layers.addLayer(
      L.polyline([centerLatLng, targetLatLng], {
        className: Util.pathClass(CONST.CLASSES.PATH_DASHED),
        interactive: true,
      }),
    ) as L.Polyline;
    const radiusNode = mgr.layers.addLayer(
      Util.buildNode(targetLatLng),
      CONST.PANES.NODE,
    ) as L.CircleMarker;
    const finalCenter = mgr.layers.addLayer(
      Util.buildNode(centerLatLng, Util.nodeClass("solid")),
      CONST.PANES.NODE,
    ) as L.CircleMarker;
    // Pure create + node-pane mount (no click handler) — strictly equivalent
    // to the old buildDelIcon + addLayer. The ✕ delete click is wired in
    // attachCircleUi, which owns the deleteMeasurement from attachDelLifecycle.
    const delMarker = mountMeasureDelIcon(mgr.layers, centerLatLng, {
      title: mgr.translate("delete_tooltip"),
    }) as L.Marker;

    const mid = Util.midpoint(centerLatLng, targetLatLng);
    const radiusLabel = mgr.layers.addLayer(
      L.marker([mid.lat, mid.lng], {
        icon: Util.buildLabelDivIcon(
          Util.formatDistance(radius),
          CONST.LABEL.RADIUS_ANCHOR as [number, number],
          CONST.LABEL.CLASS_RADIUS,
        ),
        interactive: false,
      }),
      CONST.PANES.LABEL,
    ) as L.Marker;

    mgr.registerItemLayers(data.id!, [
      circle,
      radiusLine,
      radiusNode,
      finalCenter,
      delMarker,
      radiusLabel,
    ]);
    attachCircleUi(mgr, {
      layers: mgr.layers,
      circle,
      radiusLine,
      radiusNode,
      finalCenter,
      delMarker,
      radiusLabel,
      id: data.id!,
      onDelete: () => mgr.store.remove(data.id!),
      onEnd: () => {
        const center = circle.getLatLng();
        const target = radiusNode!.getLatLng();
        const newR = circle.getRadius();
        mgr.store.mutateAndPersist(data.id!, m => {
          m.center = { lng: center.lng, lat: center.lat };
          m.target = { lng: target.lng, lat: target.lat };
          m.radius = newR;
          m.area = Math.PI * newR * newR;
        });
      },
    });
  }

  start() {
    let center: L.LatLng | null = null;
    let phase = 0;
    let lastFinishTime = 0;
    let isFinalizing = false;
    const previews: CirclePreviews = {
      center: null,
      circle: null,
      line: null,
      node: null,
      label: null,
    };

    const resetPreviews = () => {
      this.clearPreviews();
      previews.center = null;
      previews.circle = null;
      previews.line = null;
      previews.node = null;
      previews.label = null;
    };

    const onMapClick = (event: L.LeafletMouseEvent) => {
      if (
        isFinalizing ||
        this.manager.currentMode !== this.type ||
        (phase !== 0 && phase !== 1)
      ) {
        return;
      }
      // Stop Leaflet propagation so clicking a data layer while drawing does
      // not also trigger the data layer's own click handler.
      L.DomEvent.stopPropagation(event);

      if (Date.now() - lastFinishTime < CONST.TIMING.CLICK_COOLDOWN) return;

      if (phase === 0) {
        center = event.latlng;
        previews.center = this.addPreview(
          Util.buildPreviewNode(center, Util.nodeClass("solid")),
          CONST.PANES.NODE,
        );
        phase = 1;
        this.map.foliplus!.hint.set(
          this.config.name,
          "",
          this.translate("hint_circle_radius"),
          { duration: HINT_DURATION.PERSIST },
        );
      } else if (phase === 1) {
        const radius = Util.distance(center!, event.latlng);
        // Ignore clicks too close to center — radius 0 creates an invisible
        // circle that cannot be interacted with and has no visual effect.
        if (radius < 1) return;
        phase = 2;
        lastFinishTime = Date.now();
        const savedCenter = center;
        this.cleanup();
        this.manager.clearActiveMode();
        isFinalizing = true;
        // The completion is the manager's timer: a control torn down inside the
        // delay disposes the owner, so the circle is never added to a map the
        // manager no longer owns.
        this.manager.timers.timeout(
          "circle-finalize",
          () => {
            finishCircle(savedCenter!, radius, event.latlng);
            isFinalizing = false;
          },
          CONST.TIMING.FINALIZE_DELAY,
        );
      }
    };

    const onMouseMove = (event: L.LeafletMouseEvent) => {
      if (phase !== 1 || !center || this.manager.currentMode !== this.type) return;
      const radius = Util.distance(center!, event.latlng);

      if (!previews.circle) {
        previews.circle = this.addPreview(
          L.circle(center, {
            radius,
            className: `${Util.pathClass(CONST.CLASSES.PATH_PREVIEW)} ${CONST.CLASSES.SHAPE_FILL}`,
            interactive: false,
          }),
        );
      } else previews.circle.setRadius(radius);

      if (!previews.line) {
        previews.line = this.addPreview(
          L.polyline([center, event.latlng], {
            className: Util.pathClass(CONST.CLASSES.PATH_PREVIEW),
            interactive: false,
          }),
        );
      } else previews.line.setLatLngs([center, event.latlng]);

      // Both endpoints live in the node pane, which sits above the graph
      // pane (circle + radius line) by z-order — no per-frame re-ordering
      // needed. The radius endpoint re-creates through moveCursorNode.
      previews.node = this.moveCursorNode(event.latlng);

      const mid = Util.midpoint(center, event.latlng);
      previews.label = this.updateOrCreateLabel(
        previews.label,
        mid,
        Util.formatDistance(radius),
        t =>
          Util.buildLabelDivIcon(
            t,
            CONST.LABEL.RADIUS_ANCHOR as [number, number],
            CONST.LABEL.CLASS_RADIUS,
          ),
      );
    };

    // A circle requires a second click to confirm the radius. After only the
    // center is placed (phase 1), the radius follows the cursor and was never
    // confirmed by the user — finalizing here would freeze an arbitrary mouse
    // position as a measurement result. Distance (2 points) and polygon
    // (3 points) differ: each vertex is a discrete click, so the geometry is
    // fully user-confirmed. finishOnExit therefore always returns false; ESC
    // cancels, drops the preview and the row, and only a second click commits.
    this.finishOnExit = () => false;

    const onContext = (event: L.LeafletMouseEvent) => {
      stopEvent(event);
      this.manager.clearActiveMode();
    };

    const finishCircle = (
      centerLatLng: L.LatLng,
      radius: number,
      targetLatLng: L.LatLng,
    ) => {
      const finalTargetLatLng =
        targetLatLng || L.CRS.Earth.destination!(centerLatLng, radius, 90);

      const circle = this.layers.addLayer(
        L.circle(centerLatLng, {
          radius,
          className: `${Util.pathClass(CONST.CLASSES.PATH_SOLID)} ${CONST.CLASSES.SHAPE_FILL}`,
          interactive: true,
        }),
      );

      const ripple = this.layers.addLayer(
        L.circle(centerLatLng, {
          radius,
          className: CONST.CLASSES.RIPPLE,
          interactive: false,
        }),
      );
      const rippleEl = (ripple as L.Circle).getElement() as SVGElement | null;
      if (rippleEl) {
        const onEnd = () => {
          rippleEl.removeEventListener("animationend", onEnd);
          this.layers.removeLayer(ripple);
        };
        rippleEl.addEventListener("animationend", onEnd);
      }

      const radiusLine = this.layers.addLayer(
        L.polyline([centerLatLng, finalTargetLatLng], {
          className: Util.pathClass(CONST.CLASSES.PATH_DASHED),
          interactive: true,
        }),
      );
      const radiusNode = this.layers.addLayer(
        Util.buildNode(finalTargetLatLng),
        CONST.PANES.NODE,
      );

      const finalCenter = this.layers.addLayer(
        Util.buildNode(centerLatLng, Util.nodeClass("solid")),
        CONST.PANES.NODE,
      );
      // See restore(): pure create + mount; click wired in attachCircleUi.
      const delMarker = mountMeasureDelIcon(this.layers, centerLatLng, {
        title: this.translate("delete_tooltip"),
      });

      const mid = Util.midpoint(centerLatLng, finalTargetLatLng);
      const radiusLabel = this.layers.addLayer(
        L.marker([mid.lat, mid.lng], {
          icon: Util.buildLabelDivIcon(
            Util.formatDistance(radius),
            CONST.LABEL.RADIUS_ANCHOR as [number, number],
            CONST.LABEL.CLASS_RADIUS,
          ),
          interactive: false,
        }),
        CONST.PANES.LABEL,
      );

      const circleId = this.nextMeasurementId();
      this.manager.store.add({
        id: circleId,
        type: this.type,
        center: { lng: centerLatLng.lng, lat: centerLatLng.lat },
        target: { lng: finalTargetLatLng.lng, lat: finalTargetLatLng.lat },
        radius,
        area: Math.PI * radius * radius,
      });

      this.manager.registerItemLayers(circleId, [
        circle,
        radiusLine,
        radiusNode,
        finalCenter,
        delMarker,
        radiusLabel,
      ]);
      attachCircleUi(this.manager, {
        layers: this.layers,
        circle: circle as L.Circle,
        radiusLine: radiusLine as L.Polyline,
        radiusNode: radiusNode as L.CircleMarker,
        finalCenter: finalCenter as L.CircleMarker,
        delMarker: delMarker as L.Marker,
        radiusLabel: radiusLabel as L.Marker,
        id: circleId,
        onDelete: () => {
          this.manager.store.remove(circleId);
        },
        onEnd: () => {
          const c = circle as L.Circle;
          const n = radiusNode as L.CircleMarker;
          const newCenter = c.getLatLng();
          const target = n.getLatLng();
          const newR = c.getRadius();
          this.manager.store.mutateAndPersist(circleId, m => {
            m.center = { lng: newCenter.lng, lat: newCenter.lat };
            m.target = { lng: target.lng, lat: target.lat };
            m.radius = newR;
            m.area = Math.PI * newR * newR;
          });
        },
      });
    };

    const circleEvents = [
      ["preclick", onMapClick],
      ["click", onMapClick],
      ["mousemove", onMouseMove],
      ["contextmenu", onContext],
    ] as MapEventHandlers;
    bindMapEvents(this.map, circleEvents);

    this.modeCleanup = () => {
      unbindMapEvents(this.map, circleEvents);
      this.clearCursorNode();
      resetPreviews();
      this.map.foliplus!.hint.clear(this.config.name);
    };
  }

  /** GeoJSON feature for a circle — properties carry id, radius and center. */
  static toGeoFeature(
    env: Pick<ControlEnv, "log" | "_">,
    data: MeasureData,
  ): GeoJSON.Feature {
    const center = data.center;
    const radius = data.radius ?? 0;
    if (!center || radius <= 0) {
      return {
        type: CONST.GEOJSON.FEATURE,
        properties: { id: data.id, type: this.TYPE, radius },
        geometry: {
          type: CONST.GEOJSON.POINT,
          coordinates: [center?.lng ?? 0, center?.lat ?? 0],
        },
      };
    }
    const circle = turf.circle([center.lng, center.lat], radius / 1000, {
      steps: 64,
      units: "kilometers",
    });
    return {
      type: CONST.GEOJSON.FEATURE,
      properties: {
        id: data.id,
        type: this.TYPE,
        name: this.getNameLabel(env),
        radius,
        center,
        area: data.area,
      },
      geometry: {
        type: CONST.GEOJSON.POLYGON,
        coordinates: circle.geometry.coordinates,
      },
    };
  }
}

export { CircleMode };
