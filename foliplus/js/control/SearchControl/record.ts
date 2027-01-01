// control/SearchControl/record — the search-history durable record: its codec and owner handle.
//
// The component owns the key, the version, the row schema and the discard
// policy; the generic persistence kernel owns the in-memory authority, the
// ordered queue, the debounce timer and the single storage write. One record
// per map: the mounted SearchControl owns it (one control per map is the
// supported policy), and the kernel reference count releases it when the last
// handle disposes.
import { HISTORY, MODE, RECORD_VERSION } from "./const.js";
import type { SearchHistoryEntry } from "./type.js";
import {
  type DomainCodec,
  type DomainHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import { isString } from "#core/value/index.js";
import { isObjectLike } from "#platform/object.js";
import type { MapLike } from "#platform/type.js";

/** The record's one domain name: the stored envelope field, so the physical
 *  shape (`{version, entries}`) is unchanged. */
const SEARCH_DOMAIN = "entries" as const;

/** The record's typed domain map: one slice. */
type SearchDomains = Record<typeof SEARCH_DOMAIN, SearchHistoryEntry[]>;

/** Dedup key. Type is part of it: typing "120,32" in addr mode yields a
 *  geocode result whose key string can collide with a coord entry's, and those
 *  are two distinct searches that must both be kept. */
const historyKey = (entry: Pick<SearchHistoryEntry, "type" | "query">): string =>
  `${entry.type}:${entry.query}`;

/**
 * Merge history entries by key. Repeated searches accumulate into a single
 * entry: the most recent one wins for timestamp and coordinates, counts are
 * summed, and an empty display field falls back to an older entry's value.
 * Map re-set keeps a key's insertion slot, so the result preserves first-seen
 * order without re-sorting the caller's list.
 */
const mergeHistoryEntries = (entries: SearchHistoryEntry[]): SearchHistoryEntry[] => {
  const byKey = new Map<string, SearchHistoryEntry>();
  for (const entry of entries) {
    const key = historyKey(entry);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...entry });
      continue;
    }
    const [newer, older] =
      existing.ts >= entry.ts ? [existing, entry] : [entry, existing];
    newer.count = existing.count + entry.count;
    newer.coordDisplay = newer.coordDisplay || older.coordDisplay;
    newer.addrDisplay = newer.addrDisplay || older.addrDisplay;
    // newer may be the incoming entry (not the one in the map) when
    // existing.ts < entry.ts, so we must update the map reference.
    byKey.set(key, newer);
  }
  return Array.from(byKey.values());
};

/** A stored row as any generation may have written it. */
type StoredHistoryEntry = Partial<SearchHistoryEntry> & { label?: string };

/** Parse one history payload into current-format rows; [] for a corrupt or
 *  all-legacy store. A non-array payload is refused (the kernel reads the
 *  domain as missing and drops it from the next write). Old-version rows are
 *  dropped, not migrated. */
const parseHistoryRows = (raw: unknown): SearchHistoryEntry[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  // Old-version tolerance removed: only complete current-format rows are
  // kept; partial or legacy rows (older bare-array shape, label-field rows,
  // missing fields) are dropped as old data rather than migrated. Non-object
  // rows ([null], strings, numbers) a corrupted store can produce are dropped
  // too — reading `row.type` on them would throw.
  const rows = (raw as StoredHistoryEntry[]).filter(
    (row): row is SearchHistoryEntry =>
      isObjectLike(row) &&
      isString(row.query) &&
      (row.type === MODE.COORD || row.type === MODE.ADDR) &&
      isString(row.coordDisplay) &&
      isString(row.addrDisplay) &&
      typeof row.lng === "number" &&
      typeof row.lat === "number" &&
      typeof row.ts === "number" &&
      typeof row.count === "number",
  );
  // Collapse any same-key duplicates the store still holds.
  return mergeHistoryEntries(rows);
};

/** The one history codec. Module-level identity: every handle in this IIFE
 *  registers this same object, and the kernel rejects a second parser. One
 *  SearchControl per map is the supported policy, so no second IIFE joins. */
const SEARCH_CODEC: DomainCodec<SearchHistoryEntry[]> = {
  parse: parseHistoryRows,
  serialize: entries => entries,
};

/** One logical writer for the map-scoped history: the mounted SearchControl
 *  joins this kernel owner, so a whole-domain write stays legal and the last
 *  handle release unloads the codec. */
const SEARCH_HISTORY_WRITER: object = {};

/** One owner capability on the search-history record. */
interface SearchHistoryRecord {
  read(): SearchHistoryEntry[];
  write(entries: SearchHistoryEntry[]): boolean;
  flush(): void;
  dispose(): void;
}

/** Open (or join) the per-map search-history record. */
const openSearchHistoryRecord = (owner: MapLike, name: string): SearchHistoryRecord => {
  const record = persistenceKernelOf(owner).registerRecord<SearchDomains>({
    key: HISTORY.STORAGE_KEY,
    version: RECORD_VERSION,
    name,
  });
  const domain: DomainHandle<SearchHistoryEntry[]> = record.domain(
    SEARCH_DOMAIN,
    SEARCH_CODEC,
    SEARCH_HISTORY_WRITER,
  );
  return {
    read: () => domain.read() ?? [],
    // Absolute projection of the live list; submitSync keeps the old
    // write-through behavior (a search is durable when it returns).
    write: entries => domain.submitSync(() => [...entries]),
    flush: () => {
      record.flush();
    },
    dispose: () => {
      record.flush();
      domain.dispose();
      record.dispose();
    },
  };
};

export { mergeHistoryEntries, openSearchHistoryRecord };
export type { SearchHistoryRecord };
