// core/layer/model/layerDoc/record — the LayerDoc registry: one record identity and one handle per domain.
//
// This is the LayerDoc registry, not the persistence kernel's record.ts: the
// kernel owns the in-memory authority, the ordered queue, the one debounce timer
// and the one storage write, while this module owns the map-scoped record
// identity and the typed domain handles layered on top of it. The storage key is
// spelled here and nowhere else, and a domain can only be registered through the
// cached handle below, so a second parser for one slice is refused instead of
// silently replacing the first.
import {
  type DomainCodec,
  type DomainHandle,
  type RecordHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import { createLogger } from "#platform/log.js";
import { scopedStorageKey } from "#platform/storage.js";
import type { MapLike } from "#platform/type.js";

/** The single storage-key suffix for the aggregated record. */
const STORAGE_SUFFIX = "layer_doc" as const;

/** The three slices of the one LayerDoc envelope. One table: the registry, the
 *  core-owned domains and LayerControl's ui domain all spell a domain through
 *  it, so a rename cannot leave a stale literal behind. */
const LAYER_DOC_DOMAIN = {
  ORDER: "order",
  INTENT: "intent",
  UI: "ui",
} as const;

/** One domain name of the LayerDoc envelope. */
type LayerDocDomainName = (typeof LAYER_DOC_DOMAIN)[keyof typeof LAYER_DOC_DOMAIN];

/** Diagnostic identity for storage logs. It is a log prefix, never part of the
 *  key, the version or the payload. */
const LAYER_DOC_LOG_NAME = "LayerDoc" as const;

/** Module diagnostics prefix for every message this module throws. */
const log = createLogger("LayerDoc");

/** The one shape gate: a record with any other version is discarded whole.
 *  v2 renamed the node delete marker `hidden` to `tombstone`; an old record is
 *  not migrated or dual-read, it is discarded once by the persistence policy. */
const RECORD_VERSION = 2;

/** One timer for the whole record, so two domain writers cannot race a save. */
const SAVE_DEBOUNCE_MS = 100;

const layerDocKeyOf = (map: MapLike): string => scopedStorageKey(map, STORAGE_SUFFIX);

/** One logical writer's handle for one domain. The writer tag is an identity,
 *  never serialized: it is the key that keeps two owners of one slice apart. */
interface RegisteredDomain {
  readonly handle: DomainHandle<unknown>;
}

/** One domain's registrations: the codec the slice currently binds and one
 *  handle per writer. `writers` is weak, so a tag is not kept alive by the
 *  registry. There is no separate writer count: the kernel is the one authority
 *  on how many owners a slice has, so this table only mirrors its codec. */
interface DomainRegistration {
  /** The codec the kernel accepted most recently. Compared by identity for the
   *  diagnostic message; the kernel itself refuses a conflicting parser. */
  codec: unknown;
  readonly writers: WeakMap<object, RegisteredDomain>;
}

/** One kernel record per map: the kernel owns the in-memory authority, the
 *  ordered queue, the debounce timer and the single storage write. Domains are
 *  cached per logical writer, so each writer owns its own paths. */
const recordsByMap = new WeakMap<object, RecordHandle>();
const domainsByMap = new WeakMap<object, Map<LayerDocDomainName, DomainRegistration>>();

const recordOf = (map: MapLike): RecordHandle => {
  let record = recordsByMap.get(map);
  if (record === undefined) {
    record = persistenceKernelOf(map).registerRecord({
      key: layerDocKeyOf(map),
      version: RECORD_VERSION,
      // Diagnostic prefix only; it never reaches the key or the payload.
      name: LAYER_DOC_LOG_NAME,
      debounceMs: SAVE_DEBOUNCE_MS,
    });
    recordsByMap.set(map, record);
  }
  return record;
};

/** The stable owner handle per (map, domain, writer). Caching is what lets
 *  consecutive updates of one writer merge in the queue instead of arriving as
 *  new owners, while two writers of one domain stay separate owners. */
const registeredDomainOf = <D>(
  map: MapLike,
  name: LayerDocDomainName,
  codec: DomainCodec<D>,
  writerTag: object,
): DomainHandle<D> => {
  let byName = domainsByMap.get(map);
  if (byName === undefined) {
    byName = new Map();
    domainsByMap.set(map, byName);
  }
  let registration = byName.get(name);
  if (registration === undefined) {
    registration = { codec, writers: new WeakMap() };
    byName.set(name, registration);
  }
  const existing = registration.writers.get(writerTag);
  if (existing !== undefined) {
    // A live handle means the slice is still bound to the codec it registered:
    // a different parser for one slice is two sources of truth.
    if (registration.codec !== codec) {
      throw new Error(
        log.msg(`layer_doc domain "${name}" is already registered by another codec`),
      );
    }
    return existing.handle as DomainHandle<D>;
  }
  let handle: DomainHandle<unknown>;
  try {
    handle = recordOf(map).domain(name, codec as DomainCodec<unknown>, writerTag);
  } catch (error) {
    // The kernel refused a second parser for a loaded slice: keep this
    // module's domain-specific message. Any other kernel refusal is its own.
    if (registration.codec !== codec) {
      throw new Error(
        log.msg(`layer_doc domain "${name}" is already registered by another codec`),
      );
    }
    throw error;
  }
  // The kernel accepted the codec: it either matched the loaded one or bound
  // this one after the previous owner released the slice back to raw.
  registration.codec = codec;
  registration.writers.set(writerTag, { handle });
  return handle as DomainHandle<D>;
};

/** The typed domain entry: an owner registers its codec once per map and gets
 *  the one owner capability for that slice. Codecs are module-level constants,
 *  so a second owner of the same domain can only join with the same identity. */
const layerDocDomainOf = <D>(
  map: MapLike,
  name: LayerDocDomainName,
  codec: DomainCodec<D>,
  writerTag: object,
): DomainHandle<D> => registeredDomainOf(map, name, codec, writerTag);

/** Release one typed domain capability obtained from layerDocDomainOf. The
 *  release only affects that writer's handle and paths: other writers of the
 *  same domain keep theirs. The last release unloads the codec: the live value
 *  is serialized back to raw once, so an unrelated component's later save
 *  carries the slice through and a later mount parses it again. Unknown or
 *  repeated releases are ignored: teardown must never throw. */
const layerDocDomainDispose = <D>(
  map: MapLike,
  name: LayerDocDomainName,
  codec: DomainCodec<D>,
  writerTag: object,
): void => {
  const byName = domainsByMap.get(map);
  const registration = byName?.get(name);
  if (byName === undefined || registration?.codec !== codec) return;
  const writer = registration.writers.get(writerTag);
  if (writer === undefined) return;
  registration.writers.delete(writerTag);
  writer.handle.dispose();
};

/** Write every queued domain now. Idempotent when nothing is pending. */
const flushLayerDoc = (map: MapLike): void => {
  void recordOf(map).flush();
};

export {
  LAYER_DOC_DOMAIN,
  SAVE_DEBOUNCE_MS,
  flushLayerDoc,
  layerDocDomainDispose,
  layerDocDomainOf,
  layerDocKeyOf,
};
