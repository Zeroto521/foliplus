// core/layer/model/filterIntent — user filter intents stored on the order document.
//
// A filter intent is a user choice, not a declaration and not a derived match
// set. It lives on OrderDoc.filters[layerId][namespace] so the order document
// is the only persisted intent record. `null` is an explicit tombstone (the
// user chose no filter); a missing namespace means no user choice and the
// declaration/author default applies. No DOM, no storage, no events: callers
// own apply, publish and persistence.
import { type LayerFilter, parsePersistedFilter } from "../filter.js";
import { FILTER_SOURCE } from "../filterStore.js";

type FilterNamespace = string;
type FilterValue = NonNullable<LayerFilter> | null;

/** One user-owned slot. `touched` stays `true` for every stored entry: the
 *  old `{touched, value}` shape migrates verbatim and `touched:false` never
 *  becomes a second source of truth. */
interface FilterIntent {
  readonly touched: true;
  readonly value: FilterValue;
}

type FilterRecord = Record<string, Record<FilterNamespace, FilterIntent>>;

const HEATMAP_NAMESPACE_PREFIX = "heatmap" as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Built-in slots keep their FILTER_SOURCE name; dynamic heatmap sources are
 *  namespaced so a raw source id can never collide with a built-in slot. */
const filterNamespaceOf = (source: string): FilterNamespace =>
  source === FILTER_SOURCE.GENERIC || source === FILTER_SOURCE.MEASURE
    ? source
    : `${HEATMAP_NAMESPACE_PREFIX}:${source}`;

const readFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
): FilterIntent | undefined => filters?.[layerId]?.[namespace];

/** One read path for the panel: an explicit tombstone is `null`, a missing
 *  intent falls back to the declaration (which may itself be absent). */
const resolveFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
  declared: LayerFilter,
): FilterValue | undefined => {
  const intent = readFilterIntent(filters, layerId, namespace);
  return intent === undefined ? (declared ?? undefined) : intent.value;
};

/** Write one user slot immutably. `null` records an explicit clear; it is not
 *  the same as deleting the slot (that is `resetFilterIntent`). */
const setFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
  value: FilterValue,
): FilterRecord => ({
  ...filters,
  [layerId]: { ...filters?.[layerId], [namespace]: { touched: true, value } },
});

/** Reset = delete the user intent. The declaration/author default is restored
 *  by the caller; a tombstone is never written here. */
const resetFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
): FilterRecord => {
  if (!filters?.[layerId]?.[namespace]) return filters ?? {};
  const byNamespace = { ...filters[layerId] };
  delete byNamespace[namespace];
  const next = { ...filters };
  if (Object.keys(byNamespace).length === 0) delete next[layerId];
  else next[layerId] = byNamespace;
  return next;
};

/** Drop invalid entries instead of discarding the whole order document. An
 *  absent or empty record is represented as `undefined`. */
const sanitizeFilterRecord = (raw: unknown): FilterRecord | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: FilterRecord = {};
  for (const [layerId, byNamespace] of Object.entries(raw)) {
    if (!layerId || !isRecord(byNamespace)) continue;
    const namespaces: Record<FilterNamespace, FilterIntent> = {};
    for (const [namespace, intent] of Object.entries(byNamespace)) {
      if (!namespace || !isRecord(intent) || intent.touched !== true) continue;
      if (intent.value === null) {
        namespaces[namespace] = { touched: true, value: null };
        continue;
      }
      const value = parsePersistedFilter(intent.value);
      if (value === undefined) continue;
      namespaces[namespace] = { touched: true, value };
    }
    if (Object.keys(namespaces).length > 0) out[layerId] = namespaces;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** One-shot v1 migration from the retired per-map `filter_store` record.
 *  A record that already has `filters` wins: the caller deletes the legacy
 *  key instead of merging the two shapes. This function never reads or
 *  deletes storage — that impure step belongs to the later wiring PR. */
const migrateFilterStoreV1 = (
  filters: FilterRecord | undefined,
  raw: unknown,
): { filters: FilterRecord | undefined; migrated: boolean } => {
  if (filters !== undefined) return { filters, migrated: false };
  const envelope =
    isRecord(raw) && raw.version === 1 && isRecord(raw.data) ? raw.data : raw;
  if (!isRecord(envelope) || !isRecord(envelope.layers)) {
    return { filters: undefined, migrated: false };
  }
  let next: FilterRecord | undefined;
  for (const [layerId, layer] of Object.entries(envelope.layers)) {
    if (!layerId || !isRecord(layer) || !isRecord(layer.sources)) continue;
    for (const [source, entry] of Object.entries(layer.sources)) {
      if (!source || !isRecord(entry) || entry.touched !== true) continue;
      const value = entry.value === null ? null : parsePersistedFilter(entry.value);
      if (value === undefined) continue;
      next = setFilterIntent(next, layerId, filterNamespaceOf(source), value);
    }
  }
  return { filters: next, migrated: next !== undefined };
};

export {
  filterNamespaceOf,
  migrateFilterStoreV1,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  sanitizeFilterRecord,
  setFilterIntent,
};
export type { FilterIntent, FilterNamespace, FilterRecord, FilterValue };
