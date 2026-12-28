// core/layer/model/filterIntent — user filter intents stored on the layer document.
//
// A filter intent is a user choice, not a declaration and not a derived match
// set. It lives on LayerDoc.layers[id].filter[source][namespace] so the layer document
// is the only persisted intent record. `null` is an explicit tombstone (the
// user chose no filter); a missing namespace means no user choice and the
// declaration/author default applies. No DOM, no storage, no events: callers
// own apply, publish and persistence.
import type { LayerFilter } from "./filterAst.js";
import { asObject } from "#platform/object.js";

/** The two built-in filter slots. Kept here (not in filterStore) so the pure
 *  model never depends on the host orchestration module. Their names are
 *  reserved: a dynamic source is a layer-level unique channel and must not
 *  reuse them. */
const FILTER_SOURCE = {
  MEASURE: "measure",
  GENERIC: "generic",
} as const;

/** Ownership mark for the two built-in slot names. They are reserved, so the
 *  core registration gate refuses them unless the registration carries this
 *  module-private symbol: the first-party owners (LayerControl's generic slot
 *  and MeasureControl's measure slot) pass it, while a third-party caller
 *  cannot name it. A symbol, not a boolean field, so the public registration
 *  contract cannot be spoofed by setting a property. */
const BUILTIN_FILTER_HOST: unique symbol = Symbol("foliplus.filter.builtinHost");

/** Mark one host registration as the built-in owner of a reserved slot. The
 *  mark rides a symbol key, so the public registration type stays unchanged
 *  and a third-party caller cannot claim it by spelling a field. */
const builtinFilterHostRegistration = <T extends object>(
  registration: T,
): T & { readonly [BUILTIN_FILTER_HOST]: true } => ({
  ...registration,
  [BUILTIN_FILTER_HOST]: true,
});

/** Prefix for every dynamic (non-built-in) filter source in the persisted
 *  namespace. One neutral segment, not a control's name: a record may be read
 *  before that control is mounted, so decoding cannot depend on it. */
const DYNAMIC_NAMESPACE_PREFIX = "dynamic" as const;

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

/** One owned slot as persisted on the layer record: the chosen value plus the
 *  user's ownership mark. `null` is the explicit clear (a tombstone), not a
 *  missing key. */
interface FilterSlot {
  readonly value: FilterValue;
  readonly owned: true;
}

/** One layer's owned filter slots, keyed by namespace. */
type LayerFilterState = Record<FilterNamespace, FilterSlot>;

/** Shape gate for one layer's stored filter slots. A slot needs `owned: true`
 *  and a `value` key (null allowed); the AST itself is resolve's schema and is
 *  validated by `parsePersistedFilter` where the record crosses into the
 *  control, not here (model never depends on a parser). A bad slot is dropped
 *  alone, and an empty result is undefined. */
const parseFilterState = (raw: unknown): LayerFilterState | undefined => {
  if (!isRecord(raw)) return undefined;
  const state: LayerFilterState = {};
  for (const [namespace, rawSlot] of Object.entries(raw)) {
    if (!namespace || !isRecord(rawSlot) || rawSlot.owned !== true) continue;
    if (!Object.hasOwn(rawSlot, "value")) continue;
    const value = rawSlot.value;
    if (value !== null && !isRecord(value)) continue;
    state[namespace] = { value: value as FilterValue, owned: true };
  }
  return Object.keys(state).length > 0 ? state : undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  asObject(value) !== null;

/** True for the two built-in slots. Their namespace is the bare name, so a
 *  dynamic source must never reuse the name: it would silently share the
 *  built-in persisted slot (see the reserved-name check at registration). */
const isBuiltinFilterSource = (source: string): boolean =>
  source === FILTER_SOURCE.GENERIC || source === FILTER_SOURCE.MEASURE;

/** Built-in slots keep their FILTER_SOURCE name; every dynamic source is
 *  namespaced under one neutral prefix. A dynamic source named like a built-in
 *  is rejected at registration (the names are reserved), so the projection
 *  stays unambiguous. */
const filterNamespaceOf = (source: string): FilterNamespace =>
  isBuiltinFilterSource(source) ? source : `${DYNAMIC_NAMESPACE_PREFIX}:${source}`;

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
  declared: LayerFilter | undefined,
): ResolvedFilterIntent => {
  const intent = readFilterIntent(filters, layerId, namespace);
  return intent === undefined
    ? { value: declared ?? undefined, source: "declared" }
    : { value: intent.value, source: "intent" };
};

/** Inverse of filterNamespaceOf: strip the first namespace segment. The owner
 *  prefix is opaque here, so any control's dynamic source decodes without the
 *  model knowing which control wrote it. */
const filterSourceOf = (namespace: FilterNamespace): string => {
  const separator = namespace.indexOf(":");
  return separator < 0 ? namespace : namespace.slice(separator + 1);
};

/** The one thing a stored slot must have to be projected: its value. */
type FilterSlotLike = { readonly value: FilterValue };

/** One layer's stored slots grouped by source. The record is already keyed by
 *  namespace; this only renames the key back to the source, so two sources stay
 *  two entries (never merged) and the slot (value plus ownership, when present)
 *  travels unchanged. */
const projectFilterSlots = <T extends FilterSlotLike>(
  state: Record<string, T> | undefined,
): Record<string, T> => {
  const out: Record<string, T> = {};
  for (const [namespace, slot] of Object.entries(state ?? {})) {
    out[filterSourceOf(namespace)] = slot;
  }
  return out;
};

/** The forward direction: stored layer slots -> the runtime intent record.
 *  The `touched: true` envelope is the model's own shape, so a caller
 *  projecting a persisted slot never spells it. A layer without slots is
 *  omitted and an empty projection reads as undefined, the record's "no
 *  filter" answer. */
const toFilterRecord = (
  layers: Record<string, { readonly filter?: LayerFilterState }>,
): FilterRecord | undefined => {
  const out: FilterRecord = {};
  for (const [layerId, state] of Object.entries(layers)) {
    if (!state.filter) continue;
    const byNamespace: Record<FilterNamespace, FilterIntent> = {};
    for (const [namespace, slot] of Object.entries(state.filter)) {
      byNamespace[namespace] = { touched: true, value: slot.value };
    }
    out[layerId] = byNamespace;
  }
  return Object.keys(out).length > 0 ? out : undefined;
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

export {
  BUILTIN_FILTER_HOST,
  FILTER_SOURCE,
  builtinFilterHostRegistration,
  filterNamespaceOf,
  isBuiltinFilterSource,
  projectFilterSlots,
  toFilterRecord,
  readFilterIntent,
  resetFilterIntent,
  parseFilterState,
  resolveFilterIntent,
  setFilterIntent,
};
export type {
  FilterNamespace,
  FilterRecord,
  FilterValue,
  LayerFilterState,
  ResolvedFilterIntent,
};
