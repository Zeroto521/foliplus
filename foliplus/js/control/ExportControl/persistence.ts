// control/ExportControl/persistence — export bounds persistence plus map lock: storage restore/save and pan/zoom freeze
// ExportControl bounds persistence + map lock — storage restore/save and pan/zoom freeze.
// Bodies take the ExportHost; composition.ts binds one host and the manager's
// explicit class methods delegate here, so cross-part calls stay spyable.
import * as CONST from "./const.js";
import type { ExportHost } from "./host.js";
import type { SavedBounds } from "./type.js";
import {
  type GeoBounds,
  type LatLngPoint,
  boundsToRect,
  isCoordInBounds,
} from "#core/geo/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import {
  type DomainCodec,
  type DomainHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import { createScopedTranslator } from "#platform/locale.js";
import { asObject } from "#platform/object.js";
import { nextFrame } from "#platform/throttle.js";
import type { MapLike } from "#platform/type.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const translate = createScopedTranslator(CONFIG);

/** The record's one domain name: the stored envelope field, so the physical
 *  shape (`{version, data}`) is unchanged. */
const BOUNDS_DOMAIN = "data" as const;

/** The record's typed domain map: one slice. */
type ExportDomains = Record<typeof BOUNDS_DOMAIN, SavedBounds>;

/** Read a stored rectangle only when both corners are objects with finite
 *  numbers: a hand-edited or older payload carries whatever it likes. */
const asBounds = (raw: unknown): SavedBounds | undefined => {
  const bounds = asObject(raw);
  if (bounds === null) return undefined;
  const { nw, se } = bounds as { nw?: unknown; se?: unknown };
  const corner = (value: unknown): LatLngPoint | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    const { lat, lng } = value as { lat?: unknown; lng?: unknown };
    if (typeof lat !== "number" || typeof lng !== "number") return undefined;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    return { lat, lng };
  };
  const nwPoint = corner(nw);
  const sePoint = corner(se);
  if (!nwPoint || !sePoint) return undefined;
  if (
    !isCoordInBounds(nwPoint.lng, nwPoint.lat) ||
    !isCoordInBounds(sePoint.lng, sePoint.lat)
  ) {
    return undefined;
  }
  return { nw: nwPoint, se: sePoint };
};

/** The one rectangle codec. A payload it refuses reads as a missing domain and
 *  is dropped from the next envelope write (no migration); a record of another
 *  version never reaches it (the kernel's version gate discards it whole). */
const BOUNDS_CODEC: DomainCodec<SavedBounds> = {
  parse: asBounds,
  serialize: bounds => bounds,
};

/** One logical writer for the map-scoped rectangle: the mounted ExportControl
 *  joins this kernel owner, so a whole-domain write stays legal and the last
 *  release unloads the codec. */
const BOUNDS_WRITER: object = {};

/** One owner capability on the export-rectangle record. */
interface ExportBoundsRecord {
  read(): SavedBounds | null;
  write(bounds: SavedBounds): boolean;
  dispose(): void;
}

/** Open (or join) the per-map export-rectangle record. */
const openExportBoundsRecord = (owner: MapLike, name: string): ExportBoundsRecord => {
  const record = persistenceKernelOf(owner).registerRecord<ExportDomains>({
    key: CONST.STORAGE.KEY,
    version: CONST.STORAGE.VERSION,
    name,
  });
  const domain: DomainHandle<SavedBounds> = record.domain(
    BOUNDS_DOMAIN,
    BOUNDS_CODEC,
    BOUNDS_WRITER,
  );
  return {
    read: () => domain.read() ?? null,
    write: bounds => domain.submitSync(() => bounds),
    dispose: () => {
      record.flush();
      domain.dispose();
      record.dispose();
    },
  };
};

const loadSavedBounds = (m: ExportHost) => {
  // Only the current envelope version is a record; a pre-envelope flat record
  // is discarded by the kernel version gate (the upgrade drops old preferences
  // once) instead of migrated.
  const bounds = m.boundsRecord.read();
  if (!bounds?.nw || !bounds.se) return;
  const mapB = m.map.getBounds();
  const overlap =
    bounds.nw.lat >= mapB.getSouth() &&
    bounds.se.lat <= mapB.getNorth() &&
    bounds.nw.lng <= mapB.getEast() &&
    bounds.se.lng >= mapB.getWest();
  if (!overlap) return;
  m.savedBounds = bounds;
};

const saveBounds = (m: ExportHost, bounds: GeoBounds) => {
  m.boundsRecord.write({
    nw: { lat: bounds.nw.lat, lng: bounds.nw.lng },
    se: { lat: bounds.se.lat, lng: bounds.se.lng },
  });
};

/** Teardown: flush and release this manager's capability. */
const disposeSavedBounds = (m: ExportHost): void => {
  m.boundsRecord.dispose();
};

/** Restore and lock crop box from saved geo bounds. */
const restoreFromSavedBounds = (m: ExportHost) => {
  m.showCropBox();
  nextFrame(() => {
    if (!m.cropState || m.cropState.isLocked) return;
    if (!m.savedBounds) return;
    m.cropState.savedGeoBounds = {
      nw: { lat: m.savedBounds.nw.lat, lng: m.savedBounds.nw.lng },
      se: { lat: m.savedBounds.se.lat, lng: m.savedBounds.se.lng },
    };
    m.lockCropBox(true);
    map.foliplus!.hint.set(CONFIG.name, "restore", translate("hint_restore"), {
      duration: HINT_DURATION.MEDIUM,
    });
  });
};

const onMapChange = (m: ExportHost, skipHint?: boolean) => {
  if (!m.cropState?.isLocked) return;
  const newRect = boundsToRect(m.map, m.cropState.geoBounds!);
  m.cropState.rect = newRect;
  m.updateBoxStyle(m.cropState.box, newRect);
  // Always check pixel limit regardless of hint visibility.
  m.checkPixelLimit(newRect);
  // Update hint text on zoom (rect changes), skip on pan (rect unchanged).
  if (!skipHint) m.showHintWithInfo(newRect, translate("hint_locked"));
};

/** Disable map interactions while an export is in progress to prevent
 *  pan/zoom from shifting layer positions mid-render (which caused
 *  offset or clipped exports).
 *
 *  The six handlers are shared Leaflet state, not this control's own: a
 *  user (or another control) may have disabled some of them before the
 *  export starts. Lock therefore records each handler's current
 *  `enabled()` state (first lock only — a repeat lock must not overwrite
 *  the record with the already-locked state) and unlock restores that
 *  exact per-handler state, clearing the record so a repeat unlock is a
 *  no-op. Missing handlers are tolerated. */
const LOCKED_HANDLER_NAMES = [
  "dragging",
  "scrollWheelZoom",
  "doubleClickZoom",
  "boxZoom",
  "keyboard",
  "touchZoom",
] as const;
type LockedHandlerName = (typeof LOCKED_HANDLER_NAMES)[number];
/** Recorded pre-lock `enabled()` state per handler, keyed by host so no
 *  field has to be added to the manager/host surface. Absent = not locked. */
const lockRecords = new WeakMap<object, Partial<Record<LockedHandlerName, boolean>>>();

const lockMap = (m: ExportHost) => {
  if (!m.map) return;
  if (!lockRecords.has(m)) {
    const record: Partial<Record<LockedHandlerName, boolean>> = {};
    for (const name of LOCKED_HANDLER_NAMES) {
      const handler = m.map[name];
      if (!handler) continue;
      record[name] = typeof handler.enabled === "function" ? handler.enabled() : true;
    }
    lockRecords.set(m, record);
  }
  for (const name of LOCKED_HANDLER_NAMES) {
    m.map[name]?.disable();
  }
};

/** Restore map interactions after export, per handler, to the state
 *  recorded by lockMap. Unlock without a preceding lock (or a repeat
 *  unlock) changes nothing. */
const unlockMap = (m: ExportHost) => {
  if (!m.map) return;
  const record = lockRecords.get(m);
  if (!record) return;
  lockRecords.delete(m);
  for (const name of LOCKED_HANDLER_NAMES) {
    if (!Object.hasOwn(record, name)) continue;
    const handler = m.map[name];
    if (!handler) continue;
    if (record[name]) handler.enable();
    else if (typeof handler.enabled === "function" && handler.enabled()) {
      handler.disable();
    }
  }
};

/** Function table bound to one host by composition.ts. */
const PERSISTENCE_METHODS = {
  disposeSavedBounds,
  loadSavedBounds,
  lockMap,
  onMapChange,
  restoreFromSavedBounds,
  saveBounds,
  unlockMap,
};

export { openExportBoundsRecord, PERSISTENCE_METHODS };
export type { ExportBoundsRecord };
