// control/MeasureControl/record — the measure durable record: its codec and owner handle.
//
// The component owns the key, the version, the parse/discard policy and the
// payload shape; the generic persistence kernel owns the in-memory authority,
// the ordered queue, the debounce timer and the single storage write. One
// record per map: the mounted MeasureControl owns it (one control per map is
// the supported policy), and the kernel reference count releases it when the
// last handle disposes.
import * as CONST from "./const.js";
import {
  type DomainCodec,
  type DomainHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import type { MapLike } from "#platform/type.js";

/** The record's one domain name: the stored envelope field, so the physical
 *  shape (`{version, items}`) is unchanged. */
const MEASURE_DOMAIN = "items" as const;

/** The record's typed domain map: one slice. */
type MeasureDomains = Record<typeof MEASURE_DOMAIN, MeasureData[]>;

/** The one payload codec. Rows are opaque to the record (the modes own their
 *  shape); a non-array payload is refused, which reads as a missing domain and
 *  is dropped from the next envelope write. A pre-envelope bare array and a
 *  record of another version never reach the codec: the kernel's version gate
 *  discards the whole record (no migration, no dual read). */
const MEASURE_CODEC: DomainCodec<MeasureData[]> = {
  parse: raw => (Array.isArray(raw) ? (raw as MeasureData[]) : undefined),
  serialize: items => items,
};

/** One logical writer for the map-scoped record: the mounted MeasureControl
 *  joins this kernel owner, so a whole-domain write stays legal and the last
 *  release unloads the codec. */
const MEASURE_WRITER: object = {};

/** One owner capability on the measure record. */
interface MeasureRecord {
  read(): MeasureData[];
  write(items: readonly MeasureData[]): boolean;
  dispose(): void;
}

/** Open (or join) the per-map measure record. */
const openMeasureRecord = (owner: MapLike, name: string): MeasureRecord => {
  const record = persistenceKernelOf(owner).registerRecord<MeasureDomains>({
    key: CONST.STORAGE.KEY,
    version: CONST.RECORD_VERSION,
    name,
  });
  const domain: DomainHandle<MeasureData[]> = record.domain(
    MEASURE_DOMAIN,
    MEASURE_CODEC,
    MEASURE_WRITER,
  );
  return {
    read: () => domain.read() ?? [],
    // Absolute projection of the live list; submitSync keeps the old
    // write-through behaviour (a mutation is durable when it returns).
    write: items => domain.submitSync(() => [...items]),
    dispose: () => {
      record.flush();
      domain.dispose();
      record.dispose();
    },
  };
};

export { openMeasureRecord };
export type { MeasureRecord };
