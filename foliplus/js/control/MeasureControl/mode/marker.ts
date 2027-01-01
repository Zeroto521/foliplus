// control/MeasureControl/mode/marker — marker mode: one geocoded location marker per click, draggable to translate.
import * as CONST from "../const.js";
import {
  bindNodeDrag,
  buildEditOverlay,
  isDragSyntheticClick,
  markDragSyntheticClick,
} from "../edit.js";
import type { MeasureManager } from "../manager/index.js";
import * as Util from "../util.js";
import {
  MeasureMode,
  createDeferredDelete,
  mountMeasureDelIcon,
  wireFinalized,
} from "./base.js";
import {
  DEL_ICON_MARKER_ANCHOR,
  createLocationMarker,
  isLiveMarker,
  toggleDelIcon,
} from "#core/leaflet/index.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { throttleRaf } from "#platform/throttle.js";

// ==================== Marker Mode ====================
/** Marker placement mode. Places a geocoded marker on click. */
class MarkerMode extends MeasureMode {
  static TYPE = CONST.MEASURE_MODE.MARKER;
  static NAME_LABEL = "Location Marker";
  static NAME_LABEL_KEY = "name_marker";

  onMarkerClickRef!: (event: L.LeafletMouseEvent) => void;

  /** Bind pin drag (translate) for a finished marker. Returns cleanup. */
  private static bindPinDrag(
    mgr: MeasureManager,
    marker: L.Marker,
    delMarker: L.Marker,
    measurement: MeasureData,
  ): () => void {
    // Guard against overlapping reverse-geocode races: if a new drag starts
    // before the previous geocode resolves, the stale result must not
    // overwrite the newer coordinates/address.
    let generation = 0;
    // Throttle persists: live-update the coords but batch the write so
    // each mousemove doesn't do its own localStorage round-trip. Mutations
    // go through store.mutate (store as single source of truth); the
    // persist call is throttled and unchanged.
    const persist = throttleRaf(() => mgr.store.persist());
    const id = measurement.id!;

    const drag = bindNodeDrag(marker, delMarker, mgr.map, {
      onDrag: (latlng: L.LatLng) => {
        delMarker.setLatLng(latlng);
        mgr.store.mutate(id, m => {
          m.lng = latlng.lng;
          m.lat = latlng.lat;
        });
        persist();
      },
      onEnd: (latlng: L.LatLng) => {
        markDragSyntheticClick();
        persist.cancel();
        const gen = ++generation;
        mgr.store.mutate(id, m => {
          m.lng = latlng.lng;
          m.lat = latlng.lat;
        });
        const code = mgr.config.localeCode;
        // onEnd is a sync callback (bindNodeDrag doesn't await it), so the
        // geocode runs as a detached fire-and-forget chain. Swallow rejections
        // to keep a failed lookup from surfacing as an unhandled rejection.
        void Util.geocodeAddress(
          mgr,
          measurement.lng!,
          measurement.lat!,
          code,
          measurement.address ?? null,
        )
          .then(addr => {
            if (gen !== generation) return; // a newer drag superseded us
            // Liveness guard (same rule as core/geo/locationMarker.ts): the pin
            // can be deleted or the control destroyed while this lookup is in
            // flight. Order matters — this must run BEFORE store.update, or the
            // resolved address lands on a record whose marker is already gone.
            if (!isLiveMarker(mgr.map, marker)) return;
            mgr.store.update(id, { address: addr });
            if (marker.getPopup()?.isOpen()) {
              marker.setPopupContent(
                Util.buildPopup(mgr, measurement.lng!, measurement.lat!, addr),
              );
            }
          })
          .catch(() => undefined);
      },
    });
    // Drag is gated by edit mode (no popup-first required), matching
    // distance/polygon/circle nodes.
    const unregisterDragToggle = mgr.registerEditDragToggle(
      enabled => drag.setEnabled(enabled),
      measurement.id,
    );

    // The pin shares the edit overlay: clicking it in edit mode shows its ✕
    // and closes every other open overlay (single selection). Outside edit
    // mode the marker's default popup (address) behavior is untouched.
    const overlay = buildEditOverlay(mgr, {
      onOpen: () => toggleDelIcon(delMarker, true),
      onEmpty: () => {
        toggleDelIcon(delMarker, false);
        marker.closePopup();
      },
      id: measurement.id,
    });

    const onPinClick = (ev: L.LeafletMouseEvent) => {
      if (!mgr.isEditMode) return;
      if (isDragSyntheticClick()) return;
      overlay.open(ev);
    };
    marker.on("click", onPinClick);

    return () => {
      persist.flush();
      generation += 1; // invalidate any in-flight geocode
      drag.cleanup();
      unregisterDragToggle();
      overlay.cleanup();
      marker.off("click", onPinClick);
    };
  }

  /**
   * Wire the finalized-marker skeleton shared by `restore()` and
   * `handleMarkerClick()`: mount the ✕, bind pin-drag, registerFinalized,
   * return a delete thunk. Kept as a static private helper (like
   * `bindPinDrag`) because both callers are static methods.
   *
   * `measurement` is passed by reference so drag mutations land on the
   * store's backing entry (a copy would leave the store stale until the
   * next full reload). `onPopupOpen` is bound to the marker's popupopen
   * event so the popup content can be refreshed when the popup is opened
   * after a late geocode resolution — bound after bindPinDrag but before
   * the deferred delete thunk is set, preserving the popup-binding position relative
   * to the ✕ lifecycle in both callers.
   *
   * Named `commitMeasurement` rather than `finalize`: this commits one
   * measurement to the map and the store, while `#platform/finalize.js` is the
   * teardown-step runner — same word, unrelated job.
   */
  private static commitMeasurement(
    mgr: MeasureManager,
    marker: L.Marker,
    measurement: MeasureData,
    at: L.LatLngExpression,
    onPopupOpen?: () => void,
  ): () => void {
    // mountMeasureDelIcon fires before the delete thunk exists, so the click
    // callback is a deferred ref assigned after wireFinalized below.
    const { onDelete, setDelete } = createDeferredDelete();
    const delMarker = mountMeasureDelIcon(
      mgr.layers,
      at,
      { title: mgr.translate("delete_tooltip"), iconAnchor: DEL_ICON_MARKER_ANCHOR },
      onDelete,
    );

    mgr.registerItemLayers(measurement.id!, [marker, delMarker]);
    const cleanupPin = MarkerMode.bindPinDrag(
      mgr,
      marker as L.Marker,
      delMarker as L.Marker,
      measurement,
    );
    // registerFinalized(cleanupPin) + the delete-then-teardown path live in
    // wireFinalized. teardown is cleanupPin itself: it already unbinds drag,
    // overlay, and edit-drag toggle, matching the previous hand-rolled path.
    const { delete: deleteMeasurement } = wireFinalized(mgr, mgr.layers, {
      id: measurement.id!,
      teardown: cleanupPin,
      removeLayers: () => {
        mgr.layers.removeLayer(marker);
        mgr.layers.removeLayer(delMarker);
      },
      onDelete: () => mgr.store.remove(measurement.id!),
    });

    if (onPopupOpen) marker.on("popupopen", onPopupOpen);

    setDelete(deleteMeasurement);
    return deleteMeasurement;
  }

  /** Rebuild a persisted marker measurement.
   *  @param mgr - MeasureManager instance.
   *  @param data - Persisted measurement data. */
  static restore(mgr: MeasureManager, data: MeasureData): void {
    const marker = createLocationMarker(
      mgr.map,
      data.lng!,
      data.lat!,
      data.address ?? null,
      mgr.translate("popup_title"),
      mgr.translate("popup_loading"),
      mgr.translate("popup_loc_label"),
      mgr.translate("popup_addr_label"),
      mgr._("foliplus.close_label"),
      mgr.config.localeCode,
      null,
      mgr.layers.mainLayer,
      addr => {
        // A marker restored with address:null (e.g. geocode was still in
        // flight when the page was reloaded) resolves its address here and
        // persists it so the next reload shows the address immediately.
        mgr.store.update(data.id!, { address: addr });
      },
      false, // do not auto-open popup on restore
    );

    MarkerMode.commitMeasurement(
      mgr,
      marker,
      data,
      L.latLng(data.lat!, data.lng!),
      () => {
        if (data.address !== null) {
          marker.setPopupContent(
            Util.buildPopup(mgr, data.lng!, data.lat!, data.address),
          );
        }
      },
    );
  }

  start() {
    this.onMarkerClickRef = this.handleMarkerClick.bind(this);
    // listener-exempt: marker mode owns the click listener; modeCleanup removes it
    this.map.on("click", this.onMarkerClickRef);
    this.modeCleanup = () => this.map.off("click", this.onMarkerClickRef);
    // A marker finalizes the instant it is placed (store.add + commitMeasurement
    // run synchronously in handleMarkerClick), so by the time Escape arrives
    // either the marker is already in the store (this mode no longer current)
    // or nothing was placed. finishOnExit only reports false: the Escape path
    // just discards the empty draw and drops the row.
    this.finishOnExit = () => false;
  }

  /** Handle marker click. */
  handleMarkerClick(event: L.LeafletMouseEvent) {
    if (this.manager.currentMode !== this.type) return;
    const lngNum = event.latlng.lng;
    const latNum = event.latlng.lat;

    // Save the measurement IMMEDIATELY (address resolved later) so the
    // marker survives a page reload even while geocoding is in flight.
    const markerId = this.nextMeasurementId();
    const measurement: {
      id: string;
      type: string;
      lng: number;
      lat: number;
      address: string | null;
    } = {
      id: markerId,
      type: this.type,
      lng: lngNum,
      lat: latNum,
      address: null,
    };
    this.manager.store.add(measurement);

    // createLocationMarker resolves the address async (popup + onAddress
    // callback) — no separate geocode call here to avoid a duplicate request.
    const marker = createLocationMarker(
      this.map,
      lngNum,
      latNum,
      null,
      this.translate("popup_title"),
      this.translate("popup_loading"),
      this.translate("popup_loc_label"),
      this.translate("popup_addr_label"),
      this._("foliplus.close_label"),
      this.config.localeCode,
      null,
      this.layers.mainLayer,
      addr => {
        this.manager.store.update(markerId, { address: addr });
      },
    );

    // Bind delete + popup events BEFORE async geocode so the ✕ works even
    // while the address lookup is still in flight.
    MarkerMode.commitMeasurement(
      this.manager,
      marker,
      measurement,
      event.latlng,
      () => {
        if (measurement.address !== null) {
          marker.setPopupContent(
            Util.buildPopup(this.manager, lngNum, latNum, measurement.address),
          );
        }
      },
    );
  }

  /** GeoJSON feature for a marker — properties carry id and address. */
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
        address: data.address,
      },
      geometry: {
        type: CONST.GEOJSON.POINT,
        coordinates: [data.lng ?? 0, data.lat ?? 0],
      },
    };
  }
}

export { MarkerMode };
