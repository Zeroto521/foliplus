// control/SearchControl/logic/search — search and suggestions logic
// SearchControl search/suggestion logic — geocoding, suggestions, result panel
// and the result marker. Moved from logic.ts; history lives in ./history.ts.
import { AUTOCOMPLETE, MODE, SOURCE, ZOOM } from "../const.js";
import type { ResultItem } from "../type.js";
import { recordHistorySearch, renderHistory, saveHistory } from "./history.js";
import { OWNED_SLOT, ownLayer } from "./owned.js";
import {
  attachSearchDelIcon,
  positionPanel,
  removePanel,
  renderResults,
} from "./panel.js";
import { REQUEST_PATH, beginRequest, isRequestCurrent } from "./request.js";
import { type SearchControlContext, parseCoord } from "./util.js";
import { fromWgs84, toWgs84 } from "#core/geo/index.js";
import {
  type CustomProvider,
  type GeocodeProvider,
  type SuggestItem,
  formatAddress,
  lastRequestAt,
  markRequest,
  noRequestUrlError,
  resolveProvider,
  warnInvalidProvider,
} from "#core/geocode/index.js";
import { createLocationMarker } from "#core/leaflet/index.js";
import { guardBlocked } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import type { ConfigSearch } from "#foliplus/config-schema.js";
import { debounce } from "#platform/debounce.js";
import { fetchWithTimeout } from "#platform/fetch.js";
import { formatLatLng } from "#platform/format.js";
import * as Icons from "#platform/icon.js";
import { resolveLocaleCode } from "#platform/locale.js";
import { clamp } from "#platform/math.js";

/** Resolve the configured geocode provider (falls back to Nominatim). */
const getProvider = (config: ConfigSearch): GeocodeProvider => {
  const spec = config.provider as string | CustomProvider | undefined;
  try {
    return resolveProvider(spec, config.providerConfig);
  } catch (error) {
    warnInvalidProvider(spec, error);
    return resolveProvider();
  }
};

/** Raw provider spec from CONFIG, forwarded to the shared runtime geocoder so
 *  custom providers resolve identically there (cache keys stay consistent). */
const providerArgs = (
  config: ConfigSearch,
): [
  string | CustomProvider | undefined,
  Record<string, unknown> | null | undefined,
] => [config.provider, config.providerConfig];

// ── Search execution ─────────────────────────────────────────────

/**
 * Coordinate search: parse raw input, validate, fly to location, place marker.
 * @param {Object} ctrl - SearchControl instance
 * @param {string} raw - User input (e.g. "121.47,31.23")
 */
const searchCoord = (ctrl: SearchControlContext, raw: string) => {
  if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) return;
  const parsed = parseCoord(raw);
  if (!parsed) {
    map.foliplus!.hint.set(ctrl.config.name, "", ctrl.translate("err_coord"), {
      duration: HINT_DURATION.LONG,
    });
    ctrl.inp.value = "";
    return;
  }
  const { lng, lat } = parsed;
  // Canonical key, not the raw input: otherwise "120,32" and "120, 32"
  // would be stored as two entries that display identically.
  const key = `${lng},${lat}`;
  map.foliplus!.hint.clear(ctrl.config.name);
  map.flyTo([lat, lng], ctrl.config.zoom);
  ownLayer(
    ctrl,
    OWNED_SLOT.MARKER,
    createLocationMarker(
      map,
      lng,
      lat,
      null,
      ctrl.translate("popup_title_coord"),
      ctrl.translate("popup_loading"),
      ctrl.translate("popup_loc_label"),
      ctrl.translate("popup_addr_label"),
      ctrl._("foliplus.close_label"),
      ctrl.config.localeCode,
      ctrl.marker,
    ),
  );
  attachSearchDelIcon(ctrl, [lat, lng]);

  const coordDisplay = formatLatLng(lng, lat);
  // History is a WGS84 record (type.ts owns that contract); the input, the
  // marker and the reverse read above stay in map CRS.
  const [wlng, wlat] = toWgs84(map, lng, lat);
  // Save coord entry immediately, then update address via reverse geocode.
  // NOTE: reverse-geocode updates the existing entry in-place to avoid
  // incrementing the count (a later addHistoryEntry for the same type:query
  // key would treat it as a repeat).
  recordHistorySearch(ctrl, key, MODE.COORD, coordDisplay, "", wlng, wlat);
  // The gate covers the reverse read too: its late address label must not write
  // history after a newer search or after the control was removed.
  const reverseSeq = beginRequest(ctrl, REQUEST_PATH.reverse);
  window.foliplus
    .reverseGeocode(map, lng, lat, ctrl.config.localeCode, ...providerArgs(ctrl.config))
    .then(addr => {
      if (!isRequestCurrent(ctrl, REQUEST_PATH.reverse, reverseSeq)) return;
      if (addr) {
        const entry = ctrl.searchHistory.find(
          e => e.type === MODE.COORD && e.query === key,
        );
        if (entry) {
          entry.addrDisplay = addr;
          saveHistory(ctrl, ctrl.searchHistory);
        }
      }
    })
    .catch(() => {
      // Reverse geocode failed — coord-only entry already saved above
    });
};

/**
 * Address search: fetch from Nominatim, cache result, render marker.
 * @param {Object} ctrl - SearchControl instance
 * @param {string} query - Address query string
 */
const searchAddress = (ctrl: SearchControlContext, query: string) => {
  if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) return;
  if (ctrl.isDisposed) return;
  // foliplus.geocode handles caching (CRS-aware), timeout, and CRS conversion internally.
  map.foliplus!.hint.set(ctrl.config.name, "", ctrl.translate("popup_loading"), {
    duration: HINT_DURATION.PERSIST,
    icon: "loading",
  });
  // One gate for the whole read: the newest query owns the map, and teardown
  // invalidates the counter so a late response cannot place a pin.
  const addrSeq = beginRequest(ctrl, REQUEST_PATH.address);
  window.foliplus
    .geocode(map, query, ctrl.config.localeCode, ...providerArgs(ctrl.config))
    .then(result => {
      if (!isRequestCurrent(ctrl, REQUEST_PATH.address, addrSeq)) return;
      map.foliplus!.hint.clear(ctrl.config.name);
      if (!result) {
        map.foliplus!.hint.set(ctrl.config.name, "", ctrl.translate("addr_not_found"), {
          duration: HINT_DURATION.LONG,
        });
        ctrl.inp.value = "";
        return;
      }
      // result is already in map CRS — render directly; convert back to
      // WGS84 for history storage (history entries are stored in WGS84).
      // renderAddressResult refuses (returns false) if another control now
      // holds a mode while the geocode request was in flight; gate the
      // history write on success so we don't record a marker that was never placed.
      if (!renderAddressResult(ctrl, result)) return;
      const wgs = toWgs84(map, result.lng, result.lat);
      const coordDisplay = formatLatLng(wgs[0], wgs[1]);
      const addrDisplay =
        formatAddress(result.displayName, map, ctrl.config.localeCode) || query;
      recordHistorySearch(
        ctrl,
        query,
        MODE.ADDR,
        coordDisplay,
        addrDisplay,
        wgs[0],
        wgs[1],
      );
    })
    .catch(() => {
      if (!isRequestCurrent(ctrl, REQUEST_PATH.address, addrSeq)) return;
      map.foliplus!.hint.clear(ctrl.config.name);
      map.foliplus!.hint.set(ctrl.config.name, "", ctrl.translate("err_addr"), {
        duration: HINT_DURATION.LONG,
      });
    });
};

// ── Suggestions / History Panel ──────────────────────────────────

const renderAddressResult = (
  ctrl: SearchControlContext,
  result: { lat: number; lng: number; displayName: string },
): boolean => {
  // The panel can stay open while another control holds a mode, so a picked
  // suggestion must not fly the map. Suggestion picks, history entry clicks,
  // and the Enter fallback all converge here; returning false lets the caller
  // skip recording history and keep the panel open with the "blocked" hint.
  if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) return false;
  // Map-CRS in, map-CRS out: both callers (the geocoder result and a picked
  // suggestion) convert at their own boundary, so this shared placement path
  // never converts again.
  const { lng, lat } = result;
  const displayName = result.displayName ?? "";

  const zoom = clamp(
    ZOOM.BASE - Math.floor(displayName.length / ZOOM.DIVISOR),
    ZOOM.MIN,
    ZOOM.MAX,
  );
  map.flyTo([lat, lng], zoom);
  ownLayer(
    ctrl,
    OWNED_SLOT.MARKER,
    createLocationMarker(
      map,
      lng,
      lat,
      displayName,
      ctrl.translate("popup_title_addr"),
      ctrl.translate("popup_loading"),
      ctrl.translate("popup_loc_label"),
      ctrl.translate("popup_addr_label"),
      ctrl._("foliplus.close_label"),
      ctrl.config.localeCode,
      ctrl.marker,
    ),
  );
  attachSearchDelIcon(ctrl, [lat, lng]);
  return true;
};

const renderSuggestions = (
  ctrl: SearchControlContext,
  results: SuggestItem[],
  query: string,
) => {
  if (results.length === 0) {
    removePanel(ctrl);
    return;
  }

  ctrl.cachedSuggestions.set(query, results);

  const items: ResultItem[] = results.map((item: SuggestItem) => {
    const displayName =
      formatAddress(item.displayName, map, ctrl.config.localeCode) || (item.name ?? "");
    const wlng = parseFloat(item.lng);
    const wlat = parseFloat(item.lat);
    // One conversion per suggestion: the panel display and the picked marker
    // share this map-CRS pair, while history keeps the WGS84 source value.
    const [mlng, mlat] = fromWgs84(map, wlng, wlat);
    const coordDisplay = formatLatLng(mlng, mlat);
    return {
      icon: Icons.ICON_LOCATION_PIN,
      source: SOURCE.SUGGESTION,
      primaryText: displayName,
      coordDisplay,
      onClick: () => {
        const placed = renderAddressResult(ctrl, {
          lat: mlat,
          lng: mlng,
          displayName,
        });
        if (!placed) return false;
        recordHistorySearch(
          ctrl,
          query,
          MODE.ADDR,
          coordDisplay,
          displayName,
          wlng,
          wlat,
        );
        return true;
      },
    };
  });

  renderResults(ctrl, items);
};

/**
 * Whether a query still matches the input box. The captured `query` is always
 * "up to date" inside its own closure, so the check has to run against the
 * live input. Shared by the cache-hit path and the render-time drop so the two
 * cannot drift; trimming keeps both in sync with the input listener.
 */
const compareWithInput = (ctrl: SearchControlContext, query: string): boolean =>
  query === ctrl.inp.value.trim();

const fetchSuggestions = (ctrl: SearchControlContext, query: string) => {
  if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) return;
  if (ctrl.isDisposed) return;

  if (query.length === 0) {
    if (ctrl.searchHistory.length > 0) renderHistory(ctrl, ctrl.mode);
    else removePanel(ctrl);
    return;
  }

  if (ctrl.mode !== MODE.ADDR) {
    removePanel(ctrl);
    return;
  }

  if (query.length < AUTOCOMPLETE.MIN_CHARS) {
    removePanel(ctrl);
    return;
  }
  const cached = ctrl.cachedSuggestions.get(query);
  // The cache survives removePanel() (index.ts clears it only on destroy), so
  // it can outlive the request that produced it. A hit only renders when the
  // input still reads the query: a stale caller must neither paint the panel
  // nor fall through to a refetch of a string nobody is looking at. Only a
  // request may retire an entry — renderSuggestions overwrites on a hit.
  if (cached) {
    if (compareWithInput(ctrl, query)) renderSuggestions(ctrl, cached, query);
    return;
  }

  const provider = getProvider(ctrl.config);
  const now = Date.now();
  // The window shares the identity-wide last-request time (kind + base URL,
  // also updated by the runtime geocoder's queue), so suggestions never race
  // past the rate limit.
  const since = Math.max(ctrl.lastSuggestFetch, lastRequestAt(provider.id));
  if (now - since < provider.throttleMs) {
    // Re-read the input at fire time, not the `query` this call was handed:
    // the retry outlives the keystroke that queued it, so the user may have
    // typed on. Capturing `query` here would target a string no longer in
    // the box, and a cache hit on it would paint the wrong results.
    // Named, so a new keystroke replaces this retry and the control's teardown
    // drops it instead of firing a lookup against a closed panel.
    ctrl.timers.timeout(
      "suggest-retry",
      () => {
        fetchSuggestions(ctrl, ctrl.inp.value.trim());
      },
      provider.throttleMs - (now - since),
    );
    return;
  }
  ctrl.lastSuggestFetch = Date.now();
  markRequest(provider.id); // share with the runtime geocoder's identity queue
  if (ctrl.suggestAbortController) ctrl.suggestAbortController.abort();
  const suggestAbort = new AbortController();
  ctrl.suggestAbortController = suggestAbort;
  const reqSeq = beginRequest(ctrl, REQUEST_PATH.suggest);

  // URL construction runs synchronously in the debounce timer, before any
  // promise exists. A provider that throws (or yields no URL) must become a
  // rejection on the chain below, or it escapes the timer as an uncaught error.
  let suggestUrl = "";
  let suggestError: unknown;
  try {
    suggestUrl = buildSearchUrl(ctrl, query, AUTOCOMPLETE.MAX_ITEMS);
  } catch (error) {
    suggestError = error;
  }
  const suggestRequest = (
    suggestUrl
      ? fetchWithTimeout(suggestUrl, {
          signal: suggestAbort.signal,
          headers: provider.headers,
        })
      : Promise.reject(suggestError ?? noRequestUrlError(provider.kind))
  )
    .then(r => r.json())
    .then((raw: unknown) => {
      // Provider normalizes raw API JSON into the shared SuggestItem shape
      // (WGS84) and this stays the suggestion's space: the panel, the marker
      // and the history record each derive from it, converting once at their
      // own boundary (renderSuggestions / cacheSuggestion).
      const results: SuggestItem[] = provider.normalizeSuggest(raw);
      if (!isRequestCurrent(ctrl, REQUEST_PATH.suggest, reqSeq)) return;
      // Same live-input check as the cache-hit path above, via one helper so
      // the two call sites cannot drift. Silently discarded: the request that
      // retired this panel already ran, so there is nothing to close, and
      // re-issuing for the new input here would race the debounce the input
      // listener already owns.
      if (!compareWithInput(ctrl, query)) return;
      // Cache first result so searchAddress can serve it from geoCache.
      // results is always an array (normalizeSuggest), so index 0 is either
      // an item or undefined.
      const first = results[0];
      if (first) {
        // cacheSuggestion's public surface is map CRS; the geocoder converts
        // back to provider WGS84 internally.
        const [mlng, mlat] = fromWgs84(
          map,
          parseFloat(first.lng),
          parseFloat(first.lat),
        );
        window.foliplus.cacheSuggestion(
          map,
          query,
          mlng,
          mlat,
          first.displayName || query,
          ...providerArgs(ctrl.config),
          resolveLocaleCode(ctrl.config),
        );
      }
      renderSuggestions(ctrl, results, query);
    })
    .catch(err => {
      if (err.name === "AbortError") return;
      if (!isRequestCurrent(ctrl, REQUEST_PATH.suggest, reqSeq)) return;
      try {
        ctrl.log.warn("suggestion fetch failed:", err);
      } finally {
        removePanel(ctrl);
      }
    });
  // Fire-and-forget: a rejection raised while settling the handlers above
  // (removePanel or the log) would otherwise go unobserved. Swallow it — the
  // fetch outcome is already handled, and swallowing keeps a late reject from
  // escaping as an unhandled rejection after the control has unloaded.
  void suggestRequest.catch(() => undefined);
};

const initDebouncedFetch = (ctrl: SearchControlContext) => {
  ctrl.debouncedFetch = debounce(
    () => fetchSuggestions(ctrl, ctrl.inp.value.trim()),
    AUTOCOMPLETE.DEBOUNCE_MS,
  );
};

const buildSearchUrl = (ctrl: SearchControlContext, q: string, limit: number) => {
  const center = map.getCenter();
  // Providers expect WGS84 bias coordinates — convert from the map CRS.
  const wgs = toWgs84(map, center.lng, center.lat);
  return getProvider(ctrl.config).suggest(
    q,
    limit,
    [wgs[0], wgs[1]],
    resolveLocaleCode(ctrl.config),
  );
};

export {
  attachSearchDelIcon,
  fetchSuggestions,
  initDebouncedFetch,
  positionPanel,
  removePanel,
  renderResults,
  searchAddress,
  searchCoord,
};
