// control/LayerControl/controlState — map-scoped UI-local fold state, split from the layer intent record.
import * as CONST from "./const.js";
import type { ControlStateRecord } from "./type.js";
import { type Debounced, debounce } from "#platform/debounce.js";
import * as Storage from "#platform/storage.js";

/** Shape version of the control-local record. It starts at 1 because the two
 *  fold fields this record owns were always flat booleans in `layer_state`: the
 *  migration is a key split, not a shape change, so no compatibility dispatch
 *  is needed on read. A future shape change follows LayerPersistence's rule —
 *  bump only when an old record would otherwise read with a different meaning. */
const CONTROL_RECORD_VERSION = 1;

/** One suffix per persisted record; the map scope is owned by Storage. */
const STORAGE_SUFFIX = "control_state" as const;

/** Only the dimensions this record owns. A caller supplies a live reader for a
 *  dimension it touched; an omitted dimension is copied through from the record
 *  the write just read, so two writers cannot wipe each other's fold state. */
type ControlLiveState = {
  foldedRoles?: () => Record<string, boolean>;
  foldedFolders?: () => Record<string, boolean>;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

const emptyControlStateRecord = (): ControlStateRecord => ({
  version: CONTROL_RECORD_VERSION,
  foldedRoles: {},
  foldedFolders: {},
});

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Read a boolean-only opinion map. A legacy array (the pre-v6 foldedRoles
 *  shape) is deliberately dropped as an empty map: it encoded only folded keys
 *  and cannot express an explicit expand, so treating it as a Record would
 *  invent an opinion the user never gave. */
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

const parseRecord = (raw: unknown): ControlStateRecord => {
  const data = asObject(raw);
  if (!data) return emptyControlStateRecord();
  return {
    version: CONTROL_RECORD_VERSION,
    foldedRoles: parseOpinions(data.foldedRoles),
    foldedFolders: parseOpinions(data.foldedFolders),
  };
};

/** Unwrap the versioned envelope before field validation. */
const parseEnvelope = (raw: unknown): ControlStateRecord => {
  const envelope = asObject(raw);
  return parseRecord(envelope && "data" in envelope ? envelope.data : raw);
};

/** Read only the two fold dimensions from an old `layer_state` payload. This
 *  reads the raw JSON through Storage.loadRecord: LayerPersistence.load() has
 *  already validated the fields into a typed layer record and no longer carries
 *  fold state, so it cannot be the migration source. Versioned envelopes and
 *  pre-envelope flat records are both accepted, since the field shape is the
 *  same in both. */
const parseLegacyFold = (raw: unknown): ControlStateRecord => parseEnvelope(raw);

const mergeFields = (
  record: ControlStateRecord,
  fields: ControlLiveState,
): ControlStateRecord => ({
  version: CONTROL_RECORD_VERSION,
  foldedRoles: fields.foldedRoles ? fields.foldedRoles() : record.foldedRoles,
  foldedFolders: fields.foldedFolders ? fields.foldedFolders() : record.foldedFolders,
});

/** The single owner of `foliplus_control_state_<mapId>`.
 *
 *  Reads prefer the new key. A key that exists is authoritative even when its
 *  payload is corrupt: falling back to `layer_state` in that case would revive
 *  fold opinions the user last changed after upgrading. Only a missing key
 *  falls back to the raw legacy payload, and the first scheduled write moves
 *  those opinions into the new record; the old record is left on disk — never
 *  deleted, rewritten, or dual-written — so a downgrade still sees its own
 *  state unchanged. */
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
    if (Storage.hasRecord(Storage.scopedStorageKey(map, STORAGE_SUFFIX))) {
      return parseEnvelope(
        Storage.loadRecord<unknown>(
          Storage.scopedStorageKey(map, STORAGE_SUFFIX),
          this.persistName,
        ),
      );
    }
    return parseLegacyFold(
      Storage.loadRecord<unknown>(CONST.STORAGE.KEY, this.persistName),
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
