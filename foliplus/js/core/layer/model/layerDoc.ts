// core/layer/model/layerDoc — the one map-scoped LayerDoc record (order + intent + ui).
//
// Design: one storage key holds one record; the domain sub-objects are owned
// by their modules (order by core/layer/model, intent/ui by the LayerControl
// persistence classes), so a corrupt domain falls back alone instead of
// taking the record down. Writes are a read-merge-write through a single
// debounce: a caller supplies only the domains it touched, and a domain it
// never supplies is copied through from storage.
//
// Migration is deliberately absent: the pre-aggregation keys are never read.
// The record carries one version marker and no reader dispatches on it: a
// record with any other version is discarded whole, which is the one shape
// gate (the domain payloads carry no version of their own). The first
// successful write of the new record removes the pre-aggregation keys
// best-effort so a stale generation cannot be mistaken for current state
// (user ruling: no compatibility branches, one release note).
import { type Debounced, debounce } from "#platform/debounce.js";
import {
  loadRecord,
  removeRecord,
  saveRecord,
  scopedStorageKey,
} from "#platform/storage.js";

type MapLike = { getContainer: () => { id: string } };

/** The single storage-key suffix for the aggregated record. */
const STORAGE_SUFFIX = "layer_doc" as const;

/** The pre-aggregation keys, removed after the first successful write.
 *  **Delete-only**: they are never read, written or migrated - the record is
 *  discarded once by the version gate above - and removeLegacyKeys is the only
 *  user. The storage-key vocabulary guard pins this list to its FORBIDDEN set
 *  and to the removal loop, so a read of one is red. */
const LEGACY_SUFFIXES = ["layer_order", "layer_state", "control_state"] as const;

/** The one shape gate: a record with any other version is discarded whole.
 *  v2 renamed the node delete marker `hidden` to `tombstone`; an old record is
 *  not migrated or dual-read, it is discarded once by the persistence policy. */
const RECORD_VERSION = 2;

/** One timer for the whole record, so two domain writers cannot race a save. */
const SAVE_DEBOUNCE_MS = 100;

const DOMAINS = ["order", "intent", "ui"] as const;

/** A domain value, or a lazy reader resolved at flush time (the live sources
 *  must be read once, at save time, so a batch collapses to its final state). */
type LayerDocValue = unknown | (() => unknown);

type LayerDocDomain = (typeof DOMAINS)[number];

type LayerDocPatch = { [K in LayerDocDomain]?: LayerDocValue };

/** The raw record as stored. Domain payloads stay `unknown` here: core owns
 *  the order parser, the LayerControl persistence classes own intent/ui. */
type LayerDocRecord = { version: number } & {
  [K in LayerDocDomain]?: unknown;
};

const layerDocKeyOf = (map: MapLike): string => scopedStorageKey(map, STORAGE_SUFFIX);

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Read the stored record. A root that is not an object, or one whose version
 *  is not the current shape marker, is discarded whole; a domain whose shape
 *  is wrong inside a current record is left for its owner's parser to reject. */
const readLayerDoc = (map: MapLike): LayerDocRecord | null => {
  const data = asObject(loadRaw(map));
  if (data?.version !== RECORD_VERSION) return null;
  const record: LayerDocRecord = { version: RECORD_VERSION };
  for (const domain of DOMAINS) {
    if (data[domain] !== undefined) record[domain] = data[domain];
  }
  return record;
};

// The record is raw JSON by design (no envelope): the version field is inside
// it and is the only shape gate.
const loadRaw = (map: MapLike): unknown =>
  loadRecord<unknown>(scopedStorageKey(map, STORAGE_SUFFIX), "LayerControl");

const resolveValue = (value: LayerDocValue): unknown =>
  typeof value === "function" ? (value as () => unknown)() : value;

/** Maps whose pre-aggregation keys were already retired. The cleanup is a
 *  one-shot migration, not part of every save: a sibling tab that still holds
 *  the old keys must not lose them to a timer that fires on every write. */
const legacyCleared = new WeakSet<object>();

/** Remove the pre-aggregation keys after the first successful write, once per
 *  map. Best effort: a failed removal is not worth failing the save that just
 *  succeeded. */
const removeLegacyKeys = (map: MapLike): void => {
  if (legacyCleared.has(map)) return;
  legacyCleared.add(map);
  for (const suffix of LEGACY_SUFFIXES) {
    try {
      removeRecord(scopedStorageKey(map, suffix), "LayerControl");
    } catch {
      // Ignored: the new record is already the source of truth.
    }
  }
};

/** Read-merge-write one patch synchronously (order persistence path, where the
 *  apply funnel must finish the write before it returns). */
const saveLayerDoc = (map: MapLike, patch: LayerDocPatch): boolean => {
  const stored = readLayerDoc(map) ?? { version: RECORD_VERSION };
  const next: LayerDocRecord = { ...stored, version: RECORD_VERSION };
  for (const domain of DOMAINS) {
    if (patch[domain] !== undefined) next[domain] = resolveValue(patch[domain]);
  }
  const ok = saveRecord(scopedStorageKey(map, STORAGE_SUFFIX), next, "LayerControl");
  if (ok) removeLegacyKeys(map);
  return ok;
};

const pendingByMap = new WeakMap<object, LayerDocPatch>();
const timerByMap = new WeakMap<object, Debounced>();

/** Queue one debounced patch. The timer is per map and shared by every domain
 *  writer, so two writers coalesce into one save of the whole record. */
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

/** Write every queued domain now. Idempotent when nothing is pending. */
const flushLayerDoc = (map: MapLike): void => {
  const pending = pendingByMap.get(map);
  if (!pending) return;
  pendingByMap.delete(map);
  saveLayerDoc(map, pending);
};

/** Drop one domain (reset layout) without touching the others.
 *
 *  @returns `true` when the record held that domain and the clear reached
 *  storage (the record was rewritten or removed); `false` when nothing was
 *  stored for the domain or the storage call failed. The other domains are
 *  always copied through, so a per-domain reset can never wipe the record. */
const clearLayerDocDomain = (map: MapLike, domain: LayerDocDomain): boolean => {
  const stored = readLayerDoc(map);
  if (stored?.[domain] === undefined) return false;
  const next: LayerDocRecord = { version: RECORD_VERSION };
  let remaining = false;
  for (const other of DOMAINS) {
    if (other !== domain && stored[other] !== undefined) {
      next[other] = stored[other];
      remaining = true;
    }
  }
  const key = scopedStorageKey(map, STORAGE_SUFFIX);
  const ok = remaining
    ? saveRecord(key, next, "LayerControl")
    : removeRecord(key, "LayerControl");
  if (ok) removeLegacyKeys(map);
  return ok;
};

export {
  SAVE_DEBOUNCE_MS,
  layerDocKeyOf,
  readLayerDoc,
  saveLayerDoc,
  queueLayerDoc,
  flushLayerDoc,
  clearLayerDocDomain,
};
