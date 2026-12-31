// control/LayerControl/persistence/controlState — the layer_doc `ui` domain: map-scoped UI-local fold + panel-open state.
import type { ControlStateRecord } from "../type.js";
import {
  LAYER_DOC_DOMAIN,
  flushLayerDoc,
  layerDocDomainDispose,
  layerDocDomainOf,
  layerDocKeyOf,
} from "#core/layer/index.js";
import type { DomainCodec, DomainHandle, LayerPath } from "#core/persistence/index.js";
import { asObject } from "#platform/object.js";

/** Only the dimensions this record owns. A caller supplies a live reader for a
 *  dimension it touched; an omitted dimension is copied through from the record
 *  the write just read, so two writers cannot wipe each other's fold state.
 *
 *  `isPanelOpen` is the one scalar dimension: the user's open/closed intent for
 *  the LayerControl panel, not the panel's DOM class (the class is the runtime
 *  projection; this record is what a reload restores from). */
type ControlLiveState = {
  foldedRoles?: () => Record<string, boolean>;
  foldedFolders?: () => Record<string, boolean>;
  isPanelOpen?: () => boolean;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

/** The ui slice's field names. The codec, the live projection and the path
 *  table all spell them through this one table. */
const UI_FIELD = {
  FOLDED_ROLES: "foldedRoles",
  FOLDED_FOLDERS: "foldedFolders",
  IS_PANEL_OPEN: "isPanelOpen",
} as const;

/** One ui-slice field name, read off the table so a name the table does not
 *  carry cannot be typed into a written path. */
type UiField = (typeof UI_FIELD)[keyof typeof UI_FIELD];

const emptyControlStateRecord = (): ControlStateRecord => ({
  [UI_FIELD.FOLDED_ROLES]: {},
  [UI_FIELD.FOLDED_FOLDERS]: {},
});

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
    [UI_FIELD.FOLDED_ROLES]: parseOpinions(data[UI_FIELD.FOLDED_ROLES]),
    [UI_FIELD.FOLDED_FOLDERS]: parseOpinions(data[UI_FIELD.FOLDED_FOLDERS]),
    // Absent reads as "no user intent": the panel falls back to the author's
    // CONFIG.isPanelOpen rather than inventing a closed opinion.
    [UI_FIELD.IS_PANEL_OPEN]: parseBoolean(data[UI_FIELD.IS_PANEL_OPEN]),
  };
};

/** The candidate projection: every supplied dimension over the current record.
 *  The kernel merges back only the declared paths, so an omitted dimension is
 *  never written even though this object carries its current value. */
const projectLiveFields = (
  record: ControlStateRecord,
  fields: ControlLiveState,
): ControlStateRecord => ({
  [UI_FIELD.FOLDED_ROLES]: fields.foldedRoles
    ? fields.foldedRoles()
    : record[UI_FIELD.FOLDED_ROLES],
  [UI_FIELD.FOLDED_FOLDERS]: fields.foldedFolders
    ? fields.foldedFolders()
    : record[UI_FIELD.FOLDED_FOLDERS],
  [UI_FIELD.IS_PANEL_OPEN]: fields.isPanelOpen
    ? fields.isPanelOpen()
    : record[UI_FIELD.IS_PANEL_OPEN],
});

/** The paths one schedule may write: exactly the dimensions the caller
 *  supplied, so two owners of the ui slice never write each other's fields. */
const livePathsOf = (fields: ControlLiveState): LayerPath[] => {
  const paths: LayerPath[] = [];
  /** The one path for a ui field — typed so a field name outside UI_FIELD
   *  cannot reach the write planner. */
  const pathOf = (field: UiField): LayerPath => [field];
  if (fields.foldedRoles) paths.push(pathOf(UI_FIELD.FOLDED_ROLES));
  if (fields.foldedFolders) paths.push(pathOf(UI_FIELD.FOLDED_FOLDERS));
  if (fields.isPanelOpen) paths.push(pathOf(UI_FIELD.IS_PANEL_OPEN));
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

/** The single owner of the layer_doc record's `ui` domain.
 *
 *  This domain is the only truth for the control's UI-local preferences (fold
 *  opinions and the panel's open intent). A missing or corrupt domain reads as
 *  the default control state; the pre-aggregation keys are never read,
 *  rewritten, or migrated, so an upgrade simply discards the old fold opinions.
 *  Every scheduled write goes through the one shared record. */
class ControlStatePersistence {
  /** This instance is one logical writer of the ui slice: its handle owns only
   *  the fields this instance schedules, and its release never touches another
   *  instance's handle. */
  private readonly writerTag: object = {};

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
    this.domainOf();
  }

  load(): ControlStateRecord {
    return this.domainOf().read() ?? emptyControlStateRecord();
  }

  schedule(fields: ControlLiveState): void {
    // Incremental, not accumulated: this call applies only the dimensions it
    // supplied over the authority. Replaying every dimension ever scheduled
    // would let an old instance's panel intent overwrite a newer one from
    // another owner; the kernel orders same-owner updates and never merges
    // across owners. The declared paths are the dimensions supplied here.
    const paths = livePathsOf(fields);
    if (paths.length === 0) return;
    this.domainOf().patch(paths, record =>
      projectLiveFields(record ?? emptyControlStateRecord(), fields),
    );
  }

  flushAll(): void {
    flushLayerDoc(map);
  }

  destroy(): void {
    this.flushAll();
    // Only this writer's handle and paths are released; the last writer on the
    // map unloads the codec.
    layerDocDomainDispose(map, LAYER_DOC_DOMAIN.UI, UI_CODEC, this.writerTag);
  }

  /** The one capability of this writer: cached by the LayerDoc registry, so
   *  every call joins the same owner. */
  private domainOf(): DomainHandle<ControlStateRecord> {
    return layerDocDomainOf(map, LAYER_DOC_DOMAIN.UI, UI_CODEC, this.writerTag);
  }
}

export { ControlStatePersistence };
