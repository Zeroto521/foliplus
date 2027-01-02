// control/SearchControl/logic/history — search history persistence, CRUD and rendering
// SearchControl history logic — persistence, CRUD and history rendering. Moved
// from logic.ts; search/suggestions live in ./search.ts.
import { HISTORY, MODE, SOURCE } from "../const.js";
import {
  type SearchHistoryRecord,
  mergeHistoryEntries,
  openSearchHistoryRecord,
} from "../record.js";
import type { ResultItem, SearchHistoryEntry, SearchType } from "../type.js";
import { OWNED_SLOT, ownLayer } from "./owned.js";
import { attachSearchDelIcon, removePanel, renderResults } from "./panel.js";
import type { SearchControlContext } from "./util.js";
import { fromWgs84 } from "#core/geo/index.js";
import { createLocationMarker } from "#core/leaflet/index.js";
import { guardBlocked } from "#core/lifecycle/index.js";
import * as Icons from "#platform/icon.js";

/** The mounted history record. One per control bundle; the kernel record it
 *  joins is per map (one control per map is the supported policy). */
let historyRecord: SearchHistoryRecord | null = null;

/** Open on first use: loadHistory runs from the control's initState, before
 *  any save, and a unit caller may save first. */
const recordOf = (ctrl: SearchControlContext): SearchHistoryRecord => {
  historyRecord ??= openSearchHistoryRecord(map, ctrl.config.name);
  return historyRecord;
};

const loadHistory = (ctrl: SearchControlContext): SearchHistoryEntry[] =>
  recordOf(ctrl).read();

const saveHistory = (
  ctrl: SearchControlContext,
  entries: SearchHistoryEntry[],
): void => {
  recordOf(ctrl).write(entries);
};

/** Write the current history through the record. Idempotent no-op when
 *  nothing is pending (write-through). Called by destroy before the in-memory
 *  array is cleared, so a last search before unmount is durable. */
const flushHistory = (): void => {
  historyRecord?.flush();
};

/** Teardown: flush, then release this control's capability. The last instance
 *  on the map unregisters the record; stored history stays. */
const disposeHistory = (): void => {
  if (historyRecord === null) return;
  historyRecord.dispose();
  historyRecord = null;
};
// ── Search History CRUD ──────────────────────────────────────────

const addHistoryEntry = (
  ctrl: SearchControlContext,
  entry: SearchHistoryEntry,
): void => {
  const updated = mergeHistoryEntries([entry, ...ctrl.searchHistory]).slice(
    0,
    HISTORY.MAX_ENTRIES,
  );
  ctrl.searchHistory = updated;
  saveHistory(ctrl, updated);
};

const recordHistorySearch = (
  ctrl: SearchControlContext,
  query: string,
  type: SearchType,
  coordDisplay: string,
  addrDisplay: string,
  lng: number,
  lat: number,
): void => {
  addHistoryEntry(ctrl, {
    query,
    type,
    coordDisplay,
    addrDisplay,
    lng,
    lat,
    ts: Date.now(),
    count: 1,
  });
};

// ── Suggestions / History Panel ──────────────────────────────────

const renderHistory = (ctrl: SearchControlContext, mode: SearchType) => {
  const entries = ctrl.searchHistory;
  const targetType = mode === MODE.ADDR ? MODE.ADDR : MODE.COORD;
  if (entries.length === 0 || !entries.some(e => e.type === targetType)) {
    removePanel(ctrl);
    return;
  }

  // Sort by search count (desc), then recency (desc) as tiebreaker
  const sorted = [...entries].sort((a, b) => b.count - a.count || b.ts - a.ts);
  const historyEntries = sorted
    .filter(e => e.type === targetType)
    .slice(0, HISTORY.MAX_DISPLAY);

  const items: ResultItem[] = historyEntries.map((entry: SearchHistoryEntry) => {
    const isAddr = entry.type === MODE.ADDR;
    // Unified panel/popup display: address first, coordinates as fallback.
    const display = entry.addrDisplay || entry.coordDisplay || "";
    // Re-entry value written into the input on click / keyboard select.
    // Type-aware: addr entries use addrDisplay, coord entries use coordDisplay,
    // so the input always gets the parseable value matching the entry's type.
    // Both are parseable — coordDisplay is the formatted coordinate string,
    // addrDisplay goes through geocode again and resolves to the same point.
    // Fall back to the stored query only if the entry's own display is missing.
    const reEntry = (isAddr ? entry.addrDisplay : entry.coordDisplay) || entry.query;
    return {
      icon: isAddr ? Icons.ICON_LOCATION_PIN : Icons.ICON_GLOBE,
      source: SOURCE.HISTORY,
      primaryText: display,
      query: reEntry,
      coordDisplay: entry.coordDisplay || null,
      onClick: () => {
        if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) {
          return false;
        }
        ctrl.inp.value = reEntry;
        // Stored entries are WGS84 (type.ts); this is the one map boundary
        // where a replayed entry becomes map coordinates again.
        const converted = fromWgs84(map, entry.lng, entry.lat);
        const lng = converted[0];
        const lat = converted[1];
        map.flyTo([lat, lng], ctrl.config.zoom);
        ownLayer(
          ctrl,
          OWNED_SLOT.MARKER,
          createLocationMarker(
            map,
            lng,
            lat,
            display,
            isAddr
              ? ctrl.translate("popup_title_addr")
              : ctrl.translate("popup_title_coord"),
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
      },
    };
  });

  renderResults(ctrl, items);
};

export {
  disposeHistory,
  flushHistory,
  loadHistory,
  recordHistorySearch,
  renderHistory,
  saveHistory,
};
