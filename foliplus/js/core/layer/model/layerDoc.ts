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
  type DomainCodec,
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

/** One registered domain slice: the codec identity is part of the contract.
 *  Two owners of the same slice must hand in the same codec object; a second
 *  parser for one slice would be two sources of truth. */
interface RegisteredDomain {
  /** Compared by identity only; the typed codec is handed to the kernel once. */
  readonly codec: unknown;
  readonly handle: DomainHandle<unknown>;
}

/** One kernel record per map: the kernel owns the in-memory authority, the
 *  ordered queue, the debounce timer and the single storage write. */
const recordsByMap = new WeakMap<object, RecordHandle>();
const domainsByMap = new WeakMap<object, Map<LayerDocDomain, RegisteredDomain>>();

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
const registeredDomainOf = <D>(
  map: MapLike,
  name: LayerDocDomain,
  codec: DomainCodec<D>,
): DomainHandle<D> => {
  let byName = domainsByMap.get(map);
  if (byName === undefined) {
    byName = new Map();
    domainsByMap.set(map, byName);
  }
  const existing = byName.get(name);
  if (existing !== undefined) {
    if (existing.codec !== codec) {
      throw new Error(
        `layer_doc domain "${name}" is already registered by another codec`,
      );
    }
    return existing.handle as DomainHandle<D>;
  }
  const handle = recordOf(map).domain(name, codec as DomainCodec<unknown>);
  byName.set(name, { codec, handle });
  return handle as DomainHandle<D>;
};

const domainOf = (map: MapLike, name: LayerDocDomain): DomainHandle<unknown> =>
  registeredDomainOf(map, name, RAW_CODEC);

/** The typed domain entry: an owner registers its codec once per map and gets
 *  the one owner capability for that slice. Codecs are module-level constants,
 *  so a second owner of the same domain can only join with the same identity. */
const layerDocDomainOf = <D>(
  map: MapLike,
  name: LayerDocDomain,
  codec: DomainCodec<D>,
): DomainHandle<D> => registeredDomainOf(map, name, codec);

/** Release one typed domain capability obtained from layerDocDomainOf. The
 *  last release unloads the codec: the live value is serialized back to raw
 *  once, so an unrelated component's later save carries the slice through and
 *  a later mount parses it again. Unknown or repeated releases are ignored:
 *  teardown must never throw. */
const layerDocDomainRelease = <D>(
  map: MapLike,
  name: LayerDocDomain,
  codec: DomainCodec<D>,
): void => {
  const byName = domainsByMap.get(map);
  const existing = byName?.get(name);
  if (byName === undefined || existing === undefined || existing.codec !== codec) {
    return;
  }
  byName.delete(name);
  existing.handle.dispose();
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
  layerDocDomainOf,
  layerDocDomainRelease,
  layerDocKeyOf,
  readLayerDoc,
  queueLayerDoc,
  flushLayerDoc,
};
