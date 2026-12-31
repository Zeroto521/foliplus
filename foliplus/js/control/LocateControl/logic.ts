// control/LocateControl/logic — locate action and watch handling
// LocateControl locate logic — locate me via the browser geolocation API.
import { CLASSES } from "./const.js";
import { fromWgs84 } from "#core/geo/index.js";
import {
  DEL_ICON_MARKER_ANCHOR,
  createLocationMarker,
  mountDelIcon,
} from "#core/leaflet/index.js";
import { guardBlocked } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import type { ConfigLocate } from "#foliplus/config-schema.js";
import { formatCoord } from "#platform/format.js";

/** Minimal ctrl interface for locate logic. `translate`, `_` and `config` come from
 *  the control instance (defineControl hands them off via ControlEnv) so
 *  this module has no module-level locale state. */
interface LocateCtrl {
  btn?: HTMLButtonElement;
  marker?: L.Marker | null;
  delIcon?: L.Marker | null;
  translate: (key: string) => string;
  _: (key: string) => string;
  config: ConfigLocate;
  /** The mounting's AbortSignal (BaseControl.signal), present when the caller is
   *  a mounted control. Locating asks the browser for permission, so the
   *  callback lands well after the click — long enough for the control to be
   *  removed while the prompt is open. Optional: the logic is also reachable
   *  without a mounting, where nothing can be torn down. */
  signal?: AbortSignal;
}

/** How long the browser may take to answer a locate request before the
 *  error path runs. Mirrors the fetch layer's client timeout (platform/fetch
 *  DEFAULT_TIMEOUT_MS): without it an unanswered permission prompt leaves
 *  the spinner and the PERSIST "locating…" hint up forever. */
const LOCATE_TIMEOUT_MS = 10_000;

/** Toggle the button's loading state — spinner while geolocation resolves. */
const setLocating = (ctrl: LocateCtrl, isLocating: boolean): void => {
  ctrl.btn?.classList.toggle(CLASSES.LOCATING, isLocating);
};

/** Remove the current location pin and its delete icon. */
const removeMarker = (ctrl: LocateCtrl) => {
  if (ctrl.delIcon) {
    map.removeLayer(ctrl.delIcon);
    ctrl.delIcon = null;
  }
  if (ctrl.marker) {
    map.removeLayer(ctrl.marker);
    ctrl.marker = null;
  }
};

/** Fly to a coordinate and place a reverse-geocoded location marker. */
const placeMarker = (ctrl: LocateCtrl, lng: number, lat: number, titleKey: string) => {
  const config = ctrl.config;
  const translate = ctrl.translate;
  const _ = ctrl._;
  map.foliplus!.hint.clear(config.name);
  map.flyTo([lat, lng], config.zoom);
  removeMarker(ctrl);
  ctrl.marker = createLocationMarker(
    map,
    lng,
    lat,
    null,
    _(titleKey),
    translate("popup_loading"),
    translate("popup_loc_label"),
    translate("popup_addr_label"),
    _("foliplus.close_label"),
    config.localeCode,
    null,
    undefined,
    undefined,
  );

  // Floating ✕ next to the pin: shown while the popup is open (popupopen),
  // hidden otherwise (popupclose), matching MeasureControl's marker UX.
  ctrl.delIcon = mountDelIcon(
    [lat, lng],
    {
      title: _("foliplus.close_label"),
      iconAnchor: DEL_ICON_MARKER_ANCHOR, // at the pin's bottom tip
    },
    m => map.addLayer(m),
    () => removeMarker(ctrl),
    ctrl.marker,
  );
};

/** Locate me via the browser geolocation API. */
const locateMe = (ctrl: LocateCtrl) => {
  const config = ctrl.config;
  const translate = ctrl.translate;
  if (guardBlocked(map, config.name, translate("blocked"))) return;
  const geo = navigator.geolocation;
  if (!geo) {
    map.foliplus!.hint.set(config.name, "", translate("err_geo"), {
      duration: HINT_DURATION.LONG,
    });
    return;
  }
  setLocating(ctrl, true);
  map.foliplus!.hint.set(config.name, "", translate("locating"), {
    duration: HINT_DURATION.PERSIST,
    icon: "loading",
  });
  // Captured here, before the API call: the mounting's signal getter throws once
  // the control is removed, and reading it inside the callback would turn a
  // late result into an exception. Both callbacks go through this one token —
  // onRemove aborts it before any cleanup runs.
  const signal = ctrl.signal;
  geo.getCurrentPosition(
    pos => {
      if (signal?.aborted) return; // the mounting went: no map to fly, no owner for the pin
      setLocating(ctrl, false);
      map.foliplus!.hint.clear(config.name);
      let lng = pos.coords.longitude;
      let lat = pos.coords.latitude;
      const converted = fromWgs84(map, lng, lat);
      lng = Number(formatCoord(converted[0]));
      lat = Number(formatCoord(converted[1]));
      placeMarker(ctrl, lng, lat, `${config.name}.popup_title_geo`);
    },
    () => {
      if (signal?.aborted) return; // a removed mounting must not announce its error
      setLocating(ctrl, false);
      map.foliplus!.hint.clear(config.name);
      map.foliplus!.hint.set(config.name, "", translate("err_geo"), {
        duration: HINT_DURATION.LONG,
      });
    },
    { timeout: LOCATE_TIMEOUT_MS },
  );
};

export { locateMe, removeMarker };
