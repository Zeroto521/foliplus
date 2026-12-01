// core/layer/semantic — pure identity and visibility queries over registry rows.
//
// The controller gathers the six visibility factors from their single sources;
// this layer only resolves tokens and buckets the answers. No DOM, map or UI,
// so a consumer can wire it to any snapshot of LayerInfo rows.
import type { LayerInfo } from "./model/layer.js";
import type { LayerRole } from "./role.js";
import {
  type VisibilityFactors,
  type VisibilityReason,
  resolveVisibility,
} from "./visibility.js";

/** A row's read-only identity envelope. id is the only key; authorName is the
 *  declaration identity (never overwritten by a rename) and name is the current
 *  display name (the rename projection). */
type LayerIdentity = Pick<LayerInfo, "authorName"> & {
  id: string;
  name: string;
  renamedFrom: string | null;
  role: LayerRole;
};

/** The public absent-reason vocabulary. It is its own union on purpose: a
 *  factor-table change must not silently alter what consumers branch on. */
type LayerVisibilityReasonCode =
  "declared" | "container" | "zoom" | "opacity" | "filter" | "ancestor";

interface LayerVisibilityRecord extends LayerIdentity {
  visible: boolean;
  reasonCode: LayerVisibilityReasonCode | null;
  reason: string | null;
  /** Effective container visibility: map membership AND no HIDDEN face.
   *  Deliberately not a literal `map.hasLayer` answer — a hidden layer can be
   *  on the map while its painted face is suppressed. */
  onMap: boolean;
  unresolved: boolean;
}

interface LayerVisibilitySet {
  visible: LayerVisibilityRecord[];
  hidden: LayerVisibilityRecord[];
  missing: string[];
  ambiguous: string[];
  /** Registered rows whose factor gather was unavailable at read time. Kept
   *  distinct from missing (no row) and from an all-false visibility answer. */
  unavailable: string[];
}

/** Everything the pure layer needs. The caller owns the factor gather: the
 *  same snapshot feeds resolveVisibility in the controller, so no factor is
 *  re-derived here (see core/layer/visibility.ts's single-source rule). A null
 *  gather means "unavailable", never all-false: a missing source must not be
 *  turned into a confident hidden-by-declared answer. */
interface SemanticSources {
  rows: readonly LayerInfo[];
  factorsOf: (row: LayerInfo) => VisibilityFactors | null;
}

interface SemanticQuery {
  resolveByName: (name: string, options?: { role?: LayerRole }) => LayerIdentity | null;
  visibilityOf: (names?: readonly string[]) => LayerVisibilitySet;
}

/** The declared-name diff projection over one query. Unavailable rows are
 *  separate from missing rows and from an all-false visibility answer. */
interface DeclaredDiff {
  present: LayerIdentity[];
  absent: LayerIdentity[];
  missing: string[];
  /** Reserved for the order-document tombstone seam and always empty today.
   *  Do not read an empty array as evidence that no layer was deleted. */
  deleted: string[];
  ambiguous: string[];
  unavailable: string[];
}

/** Human-readable, unlocalised explanation. Display only; reasonCode is the
 *  stable contract consumers branch on. */
/** The one place an internal factor reason becomes a public code. Only this
 *  map changes when the factor vocabulary moves; the public union does not. */
const REASON_CODE: Record<VisibilityReason, LayerVisibilityReasonCode> = {
  declared: "declared",
  container: "container",
  zoom: "zoom",
  opacity: "opacity",
  filter: "filter",
  ancestor: "ancestor",
};

const toReasonCode = (
  reason: VisibilityReason | null,
): LayerVisibilityReasonCode | null => (reason === null ? null : REASON_CODE[reason]);

const REASON_TEXT: Record<LayerVisibilityReasonCode, string> = {
  declared: "Hidden by its declared visibility.",
  container: "Not on the map, or its face carries HIDDEN.",
  zoom: "Outside the layer's zoom range.",
  opacity: "Resolved opacity is zero.",
  filter: "All features are filtered out.",
  ancestor: "An ancestor group is collapsed or hidden.",
};

type NamePriority = "id" | "name" | "authorName";
const NAME_PRIORITY: readonly NamePriority[] = ["id", "name", "authorName"];

// Computed key keeps this a read-only projection of the one captured field;
// the single-write guard only tolerates the registry's creation edge.
const AUTHOR_NAME_KEY = "authorName";

const identityOf = (row: LayerInfo): LayerIdentity => ({
  [AUTHOR_NAME_KEY]: row.authorName,
  id: row.id,
  name: row.name,
  renamedFrom: row.name !== row.authorName ? row.authorName : null,
  role: row.role,
});

type TokenMatch = {
  row: LayerInfo | null;
  identity: LayerIdentity | null;
  ambiguous: boolean;
};

/** id > current name > author name, with exact matching only. A role narrows
 *  within one priority tier; it never promotes a lower-priority match over a
 *  higher one that survived the narrowing. */
const matchToken = (
  rows: readonly LayerInfo[],
  name: string,
  role?: LayerRole,
): TokenMatch => {
  for (const priority of NAME_PRIORITY) {
    const hits = rows.filter(
      row => row[priority] === name && (role === undefined || row.role === role),
    );
    if (hits.length === 1) {
      return { row: hits[0], identity: identityOf(hits[0]), ambiguous: false };
    }
    if (hits.length > 1) return { row: null, identity: null, ambiguous: true };
  }
  return { row: null, identity: null, ambiguous: false };
};

const emptySet = (): LayerVisibilitySet => ({
  visible: [],
  hidden: [],
  missing: [],
  ambiguous: [],
  unavailable: [],
});

const addRecord = (
  set: LayerVisibilitySet,
  row: LayerInfo,
  factors: VisibilityFactors,
): void => {
  // row.layer === null is a diagnostic about the registry snapshot only.
  // Visibility and on-map come from the caller's single six-factor gather: a
  // late-bound folium layer can resolve on the map while its registry row is
  // still unset, and re-deriving container from the row would contradict it.
  const unresolved = row.layer === null;
  const query = resolveVisibility(factors);
  const reasonCode = toReasonCode(query.reason);
  const record: LayerVisibilityRecord = {
    ...identityOf(row),
    visible: query.visible,
    reasonCode,
    reason: reasonCode === null ? null : REASON_TEXT[reasonCode],
    onMap: factors.container,
    unresolved,
  };
  (record.visible ? set.visible : set.hidden).push(record);
};

const visibilityOf = (
  sources: SemanticSources,
  names?: readonly string[],
): LayerVisibilitySet => {
  const { rows, factorsOf } = sources;
  const set = emptySet();
  const seenUnavailable = new Set<string>();
  const record = (row: LayerInfo): void => {
    const factors = factorsOf(row);
    if (!factors) {
      if (!seenUnavailable.has(row.id)) {
        seenUnavailable.add(row.id);
        set.unavailable.push(row.id);
      }
      return;
    }
    addRecord(set, row, factors);
  };
  if (names === undefined) {
    for (const row of rows) record(row);
    return set;
  }
  const seenIds = new Set<string>();
  const seenMissing = new Set<string>();
  const seenAmbiguous = new Set<string>();
  for (const name of names) {
    const match = matchToken(rows, name);
    if (!match.row) {
      if (match.ambiguous) {
        if (!seenAmbiguous.has(name)) {
          seenAmbiguous.add(name);
          set.ambiguous.push(name);
        }
      } else if (!seenMissing.has(name)) {
        seenMissing.add(name);
        set.missing.push(name);
      }
      continue;
    }
    // A row reached by two tokens (id and one of its names) is reported once,
    // in first-token order.
    if (seenIds.has(match.row.id)) continue;
    seenIds.add(match.row.id);
    record(match.row);
  }
  return set;
};

/** Build the query shape; the controller supplies its own rows and factor
 *  gather when this layer is wired in. */
const createSemanticQuery = (sources: SemanticSources): SemanticQuery => ({
  resolveByName: (name, options) =>
    matchToken(sources.rows, name, options?.role).identity,
  visibilityOf: names => visibilityOf(sources, names),
});

export { createSemanticQuery };
export type {
  DeclaredDiff,
  LayerIdentity,
  LayerVisibilityReasonCode,
  LayerVisibilityRecord,
  LayerVisibilitySet,
  SemanticQuery,
  SemanticSources,
};
