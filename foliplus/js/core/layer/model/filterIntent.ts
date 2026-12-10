// core/layer/model/filterIntent — user filter intents stored on the order document.
//
// A filter intent is a user choice, not a declaration and not a derived match
// set. It lives on OrderDoc.filters[layerId][namespace] so the order document
// is the only persisted intent record. `null` is an explicit tombstone (the
// user chose no filter); a missing namespace means no user choice and the
// declaration/author default applies. No DOM, no storage, no events: callers
// own apply, publish and persistence.
import type { LayerFilter } from "./filterAst.js";

/** The two built-in filter slots. Kept here (not in filterStore) so the pure
 *  model never depends on the host orchestration module. */
const FILTER_SOURCE = {
  MEASURE: "measure",
  GENERIC: "generic",
} as const;

type FilterNamespace = string;
type FilterValue = NonNullable<LayerFilter> | null;

/** One user-owned slot. `touched` stays `true` for every stored entry: the
 *  `{touched, value}` shape is read verbatim, and `touched:false` never
 *  becomes a second source of truth. */
interface FilterIntent {
  readonly touched: true;
  readonly value: FilterValue;
}

type FilterRecord = Record<string, Record<FilterNamespace, FilterIntent>>;

const HEATMAP_NAMESPACE_PREFIX = "heatmap" as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** True for the two built-in slots. Their namespace is the bare name, so a
 *  dynamic source must never reuse the name: it would silently share the
 *  built-in persisted slot (see the reserved-name check at registration). */
const isBuiltinFilterSource = (source: string): boolean =>
  source === FILTER_SOURCE.GENERIC || source === FILTER_SOURCE.MEASURE;

/** Built-in slots keep their FILTER_SOURCE name; dynamic heatmap sources are
 *  namespaced under one prefix. A dynamic source named like a built-in is
 *  rejected at registration (the names are reserved), so the projection stays
 *  unambiguous. */
const filterNamespaceOf = (source: string): FilterNamespace =>
  isBuiltinFilterSource(source) ? source : `${HEATMAP_NAMESPACE_PREFIX}:${source}`;

const readFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
): FilterIntent | undefined => filters?.[layerId]?.[namespace];

/** Where a resolved filter came from: the user's stored intent or the
 *  declaration fallback. Callers that mirror a value in their own UI need the
 *  distinction; the value alone cannot tell a seeded declaration from a user
 *  choice. */
type FilterIntentSource = "intent" | "declared";

/** One resolved filter slot: the value plus the channel it came from. */
interface ResolvedFilterIntent {
  readonly value: FilterValue | undefined;
  readonly source: FilterIntentSource;
}

/** One read path for the panel: an explicit tombstone is `null`, a missing
 *  intent falls back to the declaration (which may itself be absent). The
 *  returned source names which of the two answered. */
const resolveFilterIntent = (
  filters: FilterRecord | undefined,
  layerId: string,
  namespace: FilterNamespace,
  declared: LayerFilter,
): ResolvedFilterIntent => {
  const intent = readFilterIntent(filters, layerId, namespace);
  return intent === undefined
    ? { value: declared ?? undefined, source: "declared" }
    : { value: intent.value, source: "intent" };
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

/** Parse one persisted filter value into the AST. The model owns the
 *  persisted shape, resolve owns the AST parser, so the parser is injected by
 *  the caller that crosses the read boundary instead of imported here. */
type ParseFilter = (raw: unknown) => LayerFilter;

/** Drop invalid entries instead of discarding the whole order document. An
 *  absent or empty record is represented as `undefined`. */
const sanitizeFilterRecord = (
  raw: unknown,
  parseFilter: ParseFilter,
): FilterRecord | undefined => {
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
      const value = parseFilter(intent.value);
      if (value === undefined) continue;
      namespaces[namespace] = { touched: true, value };
    }
    if (Object.keys(namespaces).length > 0) out[layerId] = namespaces;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export {
  FILTER_SOURCE,
  HEATMAP_NAMESPACE_PREFIX,
  filterNamespaceOf,
  isBuiltinFilterSource,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  sanitizeFilterRecord,
  setFilterIntent,
};
export type { FilterNamespace, FilterRecord, FilterValue, ParseFilter };
