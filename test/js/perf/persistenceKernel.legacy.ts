// test/js/perf/persistenceKernel.legacy.ts
//
// Function-level verbatim snapshot of the pre-kernel LayerDoc write path,
// kept only so the benchmark compares the real old entry points instead of a
// hand-written model. This is NOT a whole-file copy of the old module: it
// gathers functions from two production files into one fixture.
//
// Source pin: commit 64b44829f (origin/main before the persistence-kernel branch merged it;
// the layerDoc functions are identical at 3c5f695b0, the base s17 imported).
// Source blobs (git hash-object): layerDoc.ts
// 6e1724d653261f4fde7d4d301071e3d018bba953, persistence/index.ts
// 108fc43eccdac886c4b992cf91ffda5f0609cce3.
//   - foliplus/js/core/layer/model/layerDoc/index.ts: readLayerDoc, loadRaw,
//     resolveValue, saveLayerDoc, queueLayerDoc, flushLayerDoc
//   - foliplus/js/control/LayerControl/persistence/index.ts: mergeFields
//
// Verbatim means AST-exact: each function initializer was compared with the
// pinned source using the TypeScript parser and is equal, character for
// character, comments included.
//
// Adaptations, all outside those function bodies:
//   - imports are narrowed to what the copied functions use (the old module
//     imported more for the rest of itself);
//   - the type aliases below are local structural equivalents of production
//     types those modules do not export;
//   - mergeFields from the other module is appended after the layerDoc code;
//   - module-level comments and exports of the old files are not copied.
// No logic was approximated. This file is a benchmark fixture: nothing in
// production imports it.
import { type Debounced, debounce } from "#platform/debounce.js";
import { loadRecord, saveRecord, scopedStorageKey } from "#platform/storage.js";

type MapLike = { getContainer: () => { id: string } };

/** Structural equivalent of the production PersistedLayerState: one layer row
 *  with its provenance list and any persisted dimension. */
type PersistedLayerState = {
  overrides: string[];
  filter?: Record<string, unknown>;
  [dimension: string]: unknown;
};

/** Structural equivalent of LayerPersistedRecord. */
type LayerPersistedRecord = {
  renamedNames: Record<string, string>;
  layers: Record<string, PersistedLayerState>;
};

/** Structural equivalent of the interface LayerPersistence declares: the live
 *  sources a write reads. */
type LiveState = {
  renamedNames?: () => Record<string, string>;
  layers?: () => Record<string, PersistedLayerState>;
};

const STORAGE_SUFFIX = "layer_doc" as const;
const RECORD_VERSION = 2;
const SAVE_DEBOUNCE_MS = 100;
const DOMAINS = ["order", "intent", "ui"] as const;

type LayerDocValue = unknown | (() => unknown);
type LayerDocDomain = (typeof DOMAINS)[number];
type LayerDocPatch = { [K in LayerDocDomain]?: LayerDocValue };
type LayerDocRecord = { version: number } & {
  [K in LayerDocDomain]?: unknown;
};

const layerDocKeyOf = (map: MapLike): string => scopedStorageKey(map, STORAGE_SUFFIX);

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readLayerDoc = (map: MapLike): LayerDocRecord | null => {
  const data = asObject(loadRaw(map));
  if (data?.version !== RECORD_VERSION) return null;
  const record: LayerDocRecord = { version: RECORD_VERSION };
  for (const domain of DOMAINS) {
    if (data[domain] !== undefined) record[domain] = data[domain];
  }
  return record;
};

const loadRaw = (map: MapLike): unknown =>
  loadRecord<unknown>(scopedStorageKey(map, STORAGE_SUFFIX), "LayerControl");

const resolveValue = (value: LayerDocValue): unknown =>
  typeof value === "function" ? (value as () => unknown)() : value;

const saveLayerDoc = (map: MapLike, patch: LayerDocPatch): boolean => {
  const stored = readLayerDoc(map) ?? { version: RECORD_VERSION };
  const next: LayerDocRecord = { ...stored, version: RECORD_VERSION };
  for (const domain of DOMAINS) {
    if (patch[domain] !== undefined) next[domain] = resolveValue(patch[domain]);
  }
  const ok = saveRecord(scopedStorageKey(map, STORAGE_SUFFIX), next, "LayerControl");
  return ok;
};

const pendingByMap = new WeakMap<object, LayerDocPatch>();
const timerByMap = new WeakMap<object, Debounced>();

const queueLayerDoc = (map: MapLike, patch: LayerDocPatch): void => {
  const pending = pendingByMap.get(map) ?? {};
  for (const domain of DOMAINS) {
    if (patch[domain] !== undefined) pending[domain] = patch[domain];
  }
  pendingByMap.set(map, pending);
  let timer = timerByMap.get(map);
  if (!timer) {
    timer = debounce(() => flushLayerDoc(map), SAVE_DEBOUNCE_MS);
    timerByMap.set(map, timer);
  }
  timer();
};

const flushLayerDoc = (map: MapLike): void => {
  const pending = pendingByMap.get(map);
  if (!pending) return;
  pendingByMap.delete(map);
  saveLayerDoc(map, pending);
};

const mergeFields = (
  record: LayerPersistedRecord,
  fields: LiveState,
): LayerPersistedRecord => {
  let layers = fields.layers ? fields.layers() : record.layers;
  if (fields.layers) {
    // A visibility/name/label save rewrites the intent store's layers, which
    // do not carry filter slots. The filter runtime owns those slots on the
    // same layer record, so carry the stored filter through for every layer
    // (including a filter-only layer id that the intent store does not know).
    const merged: Record<string, PersistedLayerState> = { ...layers };
    for (const [id, stored] of Object.entries(record.layers)) {
      if (stored.filter === undefined) continue;
      const next = merged[id];
      if (next === undefined) {
        // The id disappeared from the live intent/label projection (deleted,
        // dropped or its last override was reset). Only the filter slot is
        // still owned by the filter runtime; never resurrect the old visible/
        // opacity/zoom/name/label fields by copying the stored row wholesale.
        merged[id] = { overrides: [], filter: stored.filter };
      } else if (next.filter === undefined) {
        merged[id] = { ...next, filter: stored.filter };
      }
    }
    layers = merged;
  }
  return {
    renamedNames: fields.renamedNames ? fields.renamedNames() : record.renamedNames,
    layers,
  };
};

export type { LayerPersistedRecord, LiveState, MapLike, PersistedLayerState };
export {
  RECORD_VERSION,
  SAVE_DEBOUNCE_MS,
  flushLayerDoc,
  layerDocKeyOf,
  mergeFields,
  queueLayerDoc,
  readLayerDoc,
  saveLayerDoc,
};
