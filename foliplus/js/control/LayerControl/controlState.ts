// control/LayerControl/controlState — map-scoped UI-local fold + panel-open state, split from the layer intent record.
import * as CONST from "./const.js";
import type { ControlStateRecord } from "./type.js";
import { type Debounced, debounce } from "#platform/debounce.js";
import * as Storage from "#platform/storage.js";

/** Shape marker of the control-local record. It is written into every record
 *  but never used to dispatch a compatibility path: the user decided that an
 *  upgrade discards fold preferences from the old layer_state key. v2 added
 *  `panelOpen`; a v1 record reads it as the default (closed) because the field
 *  parser owns the fallback, not a version branch. */
const CONTROL_RECORD_VERSION = 2;

/** One suffix per persisted record; the map scope is owned by Storage. */
const STORAGE_SUFFIX = "control_state" as const;

/** Only the dimensions this record owns. A caller supplies a live reader for a
 *  dimension it touched; an omitted dimension is copied through from the record
 *  the write just read, so two writers cannot wipe each other's fold state.
 *
 *  `panelOpen` is the one scalar dimension: the user's open/closed intent for
 *  the LayerControl panel, not the panel's DOM class (the class is the runtime
 *  projection; this record is what a reload restores from). */
type ControlLiveState = {
  foldedRoles?: () => Record<string, boolean>;
  foldedFolders?: () => Record<string, boolean>;
  panelOpen?: () => boolean;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

const emptyControlStateRecord = (): ControlStateRecord => ({
  version: CONTROL_RECORD_VERSION,
  foldedRoles: {},
  foldedFolders: {},
  panelOpen: false,
});

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Read a boolean-only opinion map. An array (the pre-v6 foldedRoles shape) is
 *  deliberately dropped as an empty map: it encoded only folded keys and
 *  cannot express an explicit expand, so treating it as a Record would invent
 *  an opinion the user never gave. */
const parseOpinions = (raw: unknown): Record<string, boolean> => {
  if (Array.isArray(raw)) return {};
  const data = asObject(raw);
  if (!data) return {};
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
};

/** A scalar opinion is only trusted in its exact type: a persisted string,
 *  number or object is a corrupt value, so it reads as the default instead of
 *  being coerced into an intent the user never expressed. */
const parseBoolean = (raw: unknown, fallback: boolean): boolean =>
  typeof raw === "boolean" ? raw : fallback;

const parseRecord = (raw: unknown): ControlStateRecord => {
  const data = asObject(raw);
  if (!data) return emptyControlStateRecord();
  return {
    version: CONTROL_RECORD_VERSION,
    foldedRoles: parseOpinions(data.foldedRoles),
    foldedFolders: parseOpinions(data.foldedFolders),
    // Absent (a v1 record) reads as the default: closed, matching the state
    // the panel is built in before the first toggle.
    panelOpen: parseBoolean(data.panelOpen, false),
  };
};

/** Unwrap the versioned envelope before field validation. No version dispatch:
 *  an unknown or missing marker is still parsed by the current field rules. */
const parseEnvelope = (raw: unknown): ControlStateRecord => {
  const envelope = asObject(raw);
  return parseRecord(envelope && "data" in envelope ? envelope.data : raw);
};

const mergeFields = (
  record: ControlStateRecord,
  fields: ControlLiveState,
): ControlStateRecord => ({
  version: CONTROL_RECORD_VERSION,
  foldedRoles: fields.foldedRoles ? fields.foldedRoles() : record.foldedRoles,
  foldedFolders: fields.foldedFolders ? fields.foldedFolders() : record.foldedFolders,
  panelOpen: fields.panelOpen ? fields.panelOpen() : record.panelOpen,
});

/** The single owner of `foliplus_control_state_<mapId>`.
 *
 *  This key is the only truth for the control's UI-local preferences (fold
 *  opinions and the panel's open intent). A missing or corrupt record reads as
 *  the default control state; the old `layer_state` key is never read,
 *  rewritten, or migrated, so an upgrade simply discards the old fold opinions.
 *  Every scheduled write goes to this key alone. */
class ControlStatePersistence {
  /** Class-owned view of the single-source key and shape version. The key is
   *  read lazily: a module-level IIFE `map` read would capture whichever map
   *  happened to be current when this module was first imported. No top-level
   *  export (or dead-export baseline entry) is needed. */
  static get storageKey(): string {
    return Storage.scopedStorageKey(map, STORAGE_SUFFIX);
  }
  static readonly recordVersion = CONTROL_RECORD_VERSION;

  private readonly persistName: string;

  private timer: Debounced | undefined;

  private fields: ControlLiveState = {};

  constructor() {
    this.persistName = CONFIG.name;
  }

  load(): ControlStateRecord {
    return parseEnvelope(
      Storage.loadRecord<unknown>(
        Storage.scopedStorageKey(map, STORAGE_SUFFIX),
        this.persistName,
      ),
    );
  }

  schedule(fields: ControlLiveState): void {
    Object.assign(this.fields, fields);
    this.timer ??= debounce(() => {
      const record = this.load();
      Storage.saveVersionedObject(Storage.scopedStorageKey(map, STORAGE_SUFFIX), {
        version: CONTROL_RECORD_VERSION,
        data: mergeFields(record, this.fields),
        name: this.persistName,
      });
    }, CONST.SAVE_DEBOUNCE_MS);
    this.timer();
  }

  flushAll(): void {
    this.timer?.flush();
  }

  destroy(): void {
    this.flushAll();
    this.timer?.cancel();
    this.timer = undefined;
  }
}

export { ControlStatePersistence };
