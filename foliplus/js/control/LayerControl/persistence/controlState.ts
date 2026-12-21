// control/LayerControl/persistence/controlState — the layer_doc `ui` domain: map-scoped UI-local fold + panel-open state.
import type { ControlStateRecord } from "../type.js";
import {
  flushLayerDoc,
  layerDocDomainDispose,
  layerDocDomainOf,
  layerDocKeyOf,
} from "#core/layer/index.js";
import type {
  DomainCodec,
  DomainHandle,
  LayerPath,
} from "#core/persistence/index.js";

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
  foldedRoles: {},
  foldedFolders: {},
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
 *  number or object is a corrupt value, so it reads as "no opinion" instead of
 *  being coerced into an intent the user never expressed. */
const parseBoolean = (raw: unknown): boolean | undefined =>
  typeof raw === "boolean" ? raw : undefined;

const parseRecord = (raw: unknown): ControlStateRecord => {
  const data = asObject(raw);
  if (!data) return emptyControlStateRecord();
  return {
    foldedRoles: parseOpinions(data.foldedRoles),
    foldedFolders: parseOpinions(data.foldedFolders),
    // Absent reads as "no user intent": the panel falls back to the author's
    // CONFIG.panel_open rather than inventing a closed opinion.
    panelOpen: parseBoolean(data.panelOpen),
  };
};

/** The candidate projection: every supplied dimension over the current record.
 *  The kernel merges back only the declared paths, so an omitted dimension is
 *  never written even though this object carries its current value. */
const projectLiveFields = (
  record: ControlStateRecord,
  fields: ControlLiveState,
): ControlStateRecord => ({
  foldedRoles: fields.foldedRoles ? fields.foldedRoles() : record.foldedRoles,
  foldedFolders: fields.foldedFolders ? fields.foldedFolders() : record.foldedFolders,
  panelOpen: fields.panelOpen ? fields.panelOpen() : record.panelOpen,
});

/** The paths one schedule may write: exactly the dimensions the caller
 *  supplied, so two owners of the ui slice never write each other's fields. */
const livePathsOf = (fields: ControlLiveState): LayerPath[] => {
  const paths: LayerPath[] = [];
  if (fields.foldedRoles) paths.push(["foldedRoles"]);
  if (fields.foldedFolders) paths.push(["foldedFolders"]);
  if (fields.panelOpen) paths.push(["panelOpen"]);
  return paths;
};

/** The ui domain codec. Module-level identity: every LayerControl instance on
 *  every map registers this same object, and the kernel rejects a second
 *  parser for one slice. A present slice always parses to a record (a corrupt
 *  field reads as no opinion); an absent slice stays absent. Serialization
 *  emits only the dimensions this owner knows, so a field from an unknown
 *  generation is dropped on the next ui write (no migration). */
const UI_CODEC: DomainCodec<ControlStateRecord> = {
  parse: raw => parseRecord(raw),
  serialize: record => record,
};

const uiDomainOf = (): DomainHandle<ControlStateRecord> =>
  layerDocDomainOf(map, "ui", UI_CODEC);

/** Mounted ui owners per map. The codec is shared; only the last owner
 *  unregisters it, so an unrelated component's save keeps the slice and a
 *  later mount parses it again. */
const uiMounts = new WeakMap<object, number>();

const acquireUiDomain = (): void => {
  const mounted = uiMounts.get(map) ?? 0;
  uiMounts.set(map, mounted + 1);
  // First owner: bind the codec now, before anyone can read the slice.
  if (mounted === 0) uiDomainOf();
};

/** Teardown never throws: a repeated release is a no-op. */
const disposeUiDomain = (): void => {
  const mounted = uiMounts.get(map) ?? 0;
  if (mounted > 1) {
    uiMounts.set(map, mounted - 1);
    return;
  }
  uiMounts.delete(map);
  layerDocDomainDispose(map, "ui", UI_CODEC);
};

/** The single owner of the layer_doc record's `ui` domain.
 *
 *  This domain is the only truth for the control's UI-local preferences (fold
 *  opinions and the panel's open intent). A missing or corrupt domain reads as
 *  the default control state; the pre-aggregation keys are never read,
 *  rewritten, or migrated, so an upgrade simply discards the old fold opinions.
 *  Every scheduled write goes through the one shared record. */
class ControlStatePersistence {
  /** Class-owned view of the single-source key. The key is read lazily: a
   *  module-level IIFE `map` read would capture whichever map happened to be
   *  current when this module was first imported. No top-level export (or
   *  dead-export baseline entry) is needed. */
  static get storageKey(): string {
    return layerDocKeyOf(map);
  }

  constructor() {
    // The domain must be bound before the panel's first load (index.ts reads
    // panelOpenOptions while building the DOM), so the earliest owner point
    // does it.
    acquireUiDomain();
  }

  load(): ControlStateRecord {
    return uiDomainOf().read() ?? emptyControlStateRecord();
  }

  schedule(fields: ControlLiveState): void {
    // Incremental, not accumulated: this call applies only the dimensions it
    // supplied over the authority. Replaying every dimension ever scheduled
    // would let an old instance's panel intent overwrite a newer one from
    // another owner; the kernel orders same-owner updates and never merges
    // across owners. The declared paths are the dimensions supplied here.
    const paths = livePathsOf(fields);
    if (paths.length === 0) return;
    uiDomainOf().patch(paths, record =>
      projectLiveFields(record ?? emptyControlStateRecord(), fields),
    );
  }

  flushAll(): void {
    flushLayerDoc(map);
  }

  destroy(): void {
    this.flushAll();
    disposeUiDomain();
  }
}

export { ControlStatePersistence };
