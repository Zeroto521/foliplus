// core/layer/model/layerDoc — the one map-scoped LayerDoc record (order + intent + ui).
//
// Design: one storage key holds one record; the domain sub-objects are owned
// by their modules (order by core/layer/model, intent/ui by the LayerControl
// persistence classes), so a corrupt domain falls back alone instead of
// taking the record down. The generic persistence kernel owns the in-memory
// authority, the ordered queue, the one debounce timer and the one storage
// write: a caller supplies only the domains it touched, and a domain it never
// supplies keeps its current value.
//
// Migration and cleanup are deliberately absent: an old record is treated as
// nonexistent and left in place. The record carries one version marker and no
// reader dispatches on it: a record with any other version is discarded whole,
// which is the one shape gate (the domain payloads carry no version of their
// own). User ruling: no compatibility branches, one release note.
import {
  type DomainHandle,
  type RecordHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import { type MapLike, scopedStorageKey } from "#platform/storage.js";

/** The single storage-key suffix for the aggregated record. */
const STORAGE_SUFFIX = "layer_doc" as const;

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

/** Read the in-memory authority. The kernel loaded and version-gated the record
 *  once; a domain whose shape is wrong inside a current record is left for its
 *  owner's parser to reject. */
const readLayerDoc = (map: MapLike): LayerDocRecord | null => {
  const stored = recordOf(map).read();
  if (stored === null) return null;
  const record: LayerDocRecord = { version: RECORD_VERSION };
  for (const domain of DOMAINS) {
    if (stored[domain] !== undefined) record[domain] = stored[domain];
  }
  return record;
};

const resolveValue = (value: LayerDocValue): unknown =>
  typeof value === "function" ? (value as () => unknown)() : value;

/** Read-merge-write one patch synchronously (order persistence path, where the
 *  apply funnel must finish the write before it returns). */
const saveLayerDoc = (map: MapLike, patch: LayerDocPatch): boolean => {
  return recordOf(map).transaction(tx => {
    for (const domain of DOMAINS) {
      const value = patch[domain];
      if (value === undefined) continue;
      // The lazy source resolves inside the one transaction, after every
      // pending update of this record has been applied.
      tx.domain(domain, RAW_CODEC).submit(() => resolveValue(value));
    }
  });
};

/** One kernel record per map: the kernel owns the in-memory authority, the
 *  ordered queue, the debounce timer and the single storage write. */
const recordsByMap = new WeakMap<object, RecordHandle>();
const domainsByMap = new WeakMap<object, Map<LayerDocDomain, DomainHandle<unknown>>>();

/** The raw codec: this facade still hands whole domain payloads to the kernel,
 *  which preserves them by reference. Domain parsers arrive with their owners
 *  (filterDoc, the LayerControl persistence classes) in the migration.
 *  One module-level identity so every registration shares the same codec. */
const RAW_CODEC = {
  parse: (value: unknown): unknown => value,
  serialize: (value: unknown): unknown => value,
};

const recordOf = (map: MapLike): RecordHandle => {
  let record = recordsByMap.get(map);
  if (record === undefined) {
    record = persistenceKernelOf(map).registerRecord({
      key: layerDocKeyOf(map),
      version: RECORD_VERSION,
      name: "LayerControl",
      debounceMs: SAVE_DEBOUNCE_MS,
    });
    recordsByMap.set(map, record);
  }
  return record;
};

/** The stable owner handle per (map, domain). Caching is what lets consecutive
 *  updates of one domain merge in the queue instead of arriving as new owners. */
const domainOf = (map: MapLike, name: LayerDocDomain): DomainHandle<unknown> => {
  let byName = domainsByMap.get(map);
  if (byName === undefined) {
    byName = new Map();
    domainsByMap.set(map, byName);
  }
  let domain = byName.get(name);
  if (domain === undefined) {
    domain = recordOf(map).domain(name, RAW_CODEC);
    byName.set(name, domain);
  }
  return domain;
};

/** Queue one debounced patch. The timer is per map and shared by every domain
 *  writer, so two writers coalesce into one save of the whole record. */
const queueLayerDoc = (map: MapLike, patch: LayerDocPatch): void => {
  for (const domain of DOMAINS) {
    const value = patch[domain];
    if (value === undefined) continue;
    // The lazy source is resolved when the kernel applies the update; it is an
    // absolute patch, so a batch collapses to its final resolver exactly like
    // the pre-kernel queue's one resolver per domain.
    domainOf(map, domain).submitReplace(() => resolveValue(value));
  }
};

/** Write every queued domain now. Idempotent when nothing is pending. */
const flushLayerDoc = (map: MapLike): void => {
  void recordOf(map).flush();
};

export {
  SAVE_DEBOUNCE_MS,
  layerDocKeyOf,
  readLayerDoc,
  saveLayerDoc,
  queueLayerDoc,
  flushLayerDoc,
};
