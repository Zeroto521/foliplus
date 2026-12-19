// test/js/perf/persistenceKernel.legacy.ts
//
// Verbatim snapshot of the pre-kernel LayerDoc write path, kept only so the
// benchmark compares the real old entry points instead of a hand-written
// model. Sources, pinned at origin/main 64b44829f:
//   - foliplus/js/core/layer/model/layerDoc.ts (the whole module: suffix,
//     version, debounce, read/save/queue/flush)
//   - foliplus/js/control/LayerControl/persistence/index.ts:138-168
//     (mergeFields)
// The function bodies are unchanged. Only the surrounding type aliases are
// local structural equivalents (the production ones are internal types of
// those modules); no logic was approximated. This file is a benchmark
// fixture: nothing in production imports it.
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
    const merged: Record<string, PersistedLayerState> = { ...layers };
    for (const [id, stored] of Object.entries(record.layers)) {
      if (stored.filter === undefined) continue;
      const next = merged[id];
      if (next === undefined) {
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
