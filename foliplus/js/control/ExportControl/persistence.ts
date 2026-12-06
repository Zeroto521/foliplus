// ExportControl bounds persistence + map lock — storage restore/save and pan/zoom freeze.
// Bodies take the ExportHost; composition.ts binds one host and the manager's
// explicit class methods delegate here, so cross-part calls stay spyable.
import * as CONST from "./const.js";
import type { ExportHost } from "./host.js";
import type { SavedBounds } from "./type.js";
import { COORD_BOUNDS, type GeoBounds, boundsToRect } from "#core/geo/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { createScopedTranslator } from "#platform/locale.js";
import * as Storage from "#platform/storage.js";
import { nextFrame } from "#platform/throttle.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const T = createScopedTranslator(CONFIG);

const loadSavedBounds = (m: ExportHost) => {
  // Only the current envelope version is a record; a pre-envelope flat record
  // is discarded (the upgrade drops old preferences once) instead of migrated.
  const data = Storage.loadVersionedObject<SavedBounds | null>(CONST.STORAGE.KEY, {
    version: CONST.STORAGE.VERSION,
    name: CONFIG.name,
  });
  if (!data?.nw || !data.se) return;
  const nw = data.nw;
  const se = data.se;
  const validLat =
    nw.lat >= -COORD_BOUNDS.LAT &&
    nw.lat <= COORD_BOUNDS.LAT &&
    se.lat >= -COORD_BOUNDS.LAT &&
    se.lat <= COORD_BOUNDS.LAT;
  const validLng =
    nw.lng >= -COORD_BOUNDS.LON &&
    nw.lng <= COORD_BOUNDS.LON &&
    se.lng >= -COORD_BOUNDS.LON &&
    se.lng <= COORD_BOUNDS.LON;
  if (!validLat || !validLng) return;
  const mapB = m.map.getBounds();
  const overlap =
    nw.lat >= mapB.getSouth() &&
    se.lat <= mapB.getNorth() &&
    nw.lng <= mapB.getEast() &&
    se.lng >= mapB.getWest();
  if (!overlap) return;
  m.savedBounds = data;
};

const saveBounds = (m: ExportHost, bounds: GeoBounds) => {
  Storage.saveVersionedObject(CONST.STORAGE.KEY, {
    version: CONST.STORAGE.VERSION,
    data: {
      nw: { lat: bounds.nw.lat, lng: bounds.nw.lng },
      se: { lat: bounds.se.lat, lng: bounds.se.lng },
    },
    name: CONFIG.name,
  });
};

/** Restore and lock crop box from saved geo bounds. */
const restoreFromSavedBounds = (m: ExportHost) => {
  m.showCropBox();
  nextFrame(() => {
    if (!m.cropState || m.cropState.locked) return;
    if (!m.savedBounds) return;
    m.cropState.savedGeoBounds = {
      nw: { lat: m.savedBounds.nw.lat, lng: m.savedBounds.nw.lng },
      se: { lat: m.savedBounds.se.lat, lng: m.savedBounds.se.lng },
    };
    m.lockCropBox(true);
    map.foliplus!.hint.set(CONFIG.name, "restore", T("hint_restore"), {
      duration: HINT_DURATION.MEDIUM,
    });
  });
};

const onMapChange = (m: ExportHost, skipHint?: boolean) => {
  if (!m.cropState?.locked) return;
  const newRect = boundsToRect(m.map, m.cropState.geoBounds!);
  m.cropState.rect = newRect;
  m.updateBoxStyle(m.cropState.box, newRect);
  // Always check pixel limit regardless of hint visibility.
  m.checkPixelLimit(newRect);
  // Update hint text on zoom (rect changes), skip on pan (rect unchanged).
  if (!skipHint) m.showHintWithInfo(newRect, T("hint_locked"));
};

/** Disable map interactions while an export is in progress to prevent
 *  pan/zoom from shifting layer positions mid-render (which caused
 *  offset or clipped exports). */
const lockMap = (m: ExportHost) => {
  if (!m.map) return;
  m.map.dragging.disable();
  m.map.scrollWheelZoom.disable();
  m.map.doubleClickZoom.disable();
  m.map.boxZoom.disable();
  m.map.keyboard.disable();
  m.map.touchZoom.disable();
};

/** Restore map interactions after export. */
const unlockMap = (m: ExportHost) => {
  if (!m.map) return;
  m.map.dragging.enable();
  m.map.scrollWheelZoom.enable();
  m.map.doubleClickZoom.enable();
  m.map.boxZoom.enable();
  m.map.keyboard.enable();
  m.map.touchZoom.enable();
};

/** Function table bound to one host by composition.ts. */
const persistenceMethods = {
  loadSavedBounds,
  lockMap,
  onMapChange,
  restoreFromSavedBounds,
  saveBounds,
  unlockMap,
};

export { persistenceMethods };
