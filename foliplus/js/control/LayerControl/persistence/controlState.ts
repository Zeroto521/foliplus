// control/LayerControl/persistence/controlState — the layer_doc `ui` domain: map-scoped UI-local fold + panel-open state.
import type { ControlStateRecord } from "../type.js";
import {
  flushLayerDoc,
  layerDocKeyOf,
  queueLayerDoc,
  readLayerDoc,
} from "#core/layer/index.js";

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

const mergeFields = (
  record: ControlStateRecord,
  fields: ControlLiveState,
): ControlStateRecord => ({
  foldedRoles: fields.foldedRoles ? fields.foldedRoles() : record.foldedRoles,
  foldedFolders: fields.foldedFolders ? fields.foldedFolders() : record.foldedFolders,
  panelOpen: fields.panelOpen ? fields.panelOpen() : record.panelOpen,
});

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

  private fields: ControlLiveState = {};

  load(): ControlStateRecord {
    return parseRecord(readLayerDoc(map)?.ui);
  }

  schedule(fields: ControlLiveState): void {
    Object.assign(this.fields, fields);
    queueLayerDoc(map, { ui: () => mergeFields(this.load(), this.fields) });
  }

  flushAll(): void {
    flushLayerDoc(map);
  }

  destroy(): void {
    this.flushAll();
  }
}

export { ControlStatePersistence };
