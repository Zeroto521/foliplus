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
interface LayerIdentity {
  id: string;
  authorName: string;
  name: string;
  renamedFrom: string | null;
  role: LayerRole;
}

/** The public absent-reason vocabulary. It mirrors the internal factor names
 *  today, but consumers branch on this type, not on the factor record. */
type LayerVisibilityReasonCode = VisibilityReason;

interface LayerVisibilityRecord extends LayerIdentity {
  visible: boolean;
  reasonCode: LayerVisibilityReasonCode | null;
  reason: string | null;
  onMap: boolean;
  unresolved: boolean;
}

interface LayerVisibilitySet {
  visible: LayerVisibilityRecord[];
  hidden: LayerVisibilityRecord[];
  missing: string[];
  ambiguous: string[];
}

/** Everything the pure layer needs. The caller owns the factor gather: the
 *  same snapshot feeds resolveVisibility in the controller, so no factor is
 *  re-derived here (see core/layer/visibility.ts's single-source rule). */
interface SemanticSources {
  rows: readonly LayerInfo[];
  factorsOf: (row: LayerInfo) => VisibilityFactors;
}

interface SemanticQuery {
  resolveByName: (name: string, options?: { role?: LayerRole }) => LayerIdentity | null;
  visibilityOf: (names?: readonly string[]) => LayerVisibilitySet;
}

const TRUE_FACTORS: VisibilityFactors = {
  declared: true,
  container: true,
  zoom: true,
  opacity: true,
  filter: true,
  ancestor: true,
};

/** Human-readable, unlocalised explanation. Display only; reasonCode is the
 *  stable contract consumers branch on. */
const REASON_TEXT: Record<VisibilityReason, string> = {
  declared: "Hidden by its declared visibility.",
  container: "Not on the map, or its face carries HIDDEN.",
  zoom: "Outside the layer's zoom range.",
  opacity: "Resolved opacity is zero.",
  filter: "All features are filtered out.",
  ancestor: "An ancestor group is collapsed or hidden.",
};

type NamePriority = "id" | "name" | "authorName";
const NAME_PRIORITY: readonly NamePriority[] = ["id", "name", "authorName"];

const identityOf = (row: LayerInfo): LayerIdentity => ({
  id: row.id,
  authorName: row.authorName,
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
});

const addRecord = (
  set: LayerVisibilitySet,
  row: LayerInfo,
  factors: VisibilityFactors,
): void => {
  const unresolved = row.layer === null;
  const query = unresolved
    ? { visible: false, reason: "container" as VisibilityReason }
    : resolveVisibility(factors);
  const record: LayerVisibilityRecord = {
    ...identityOf(row),
    visible: query.visible,
    reasonCode: query.reason,
    reason: query.reason === null ? null : REASON_TEXT[query.reason],
    onMap: unresolved ? false : factors.container,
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
  if (names === undefined) {
    for (const row of rows) addRecord(set, row, factorsOf(row));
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
    addRecord(set, match.row, factorsOf(match.row));
  }
  return set;
};

/** Build the phase-4-friendly query shape; the controller will supply its own
 *  factor gather and rows at wiring time. */
const createSemanticQuery = (sources: SemanticSources): SemanticQuery => ({
  resolveByName: (name, options) =>
    matchToken(sources.rows, name, options?.role).identity,
  visibilityOf: names => visibilityOf(sources, names),
});

/** The no-LayerControl answer: no rows, so no identity and empty buckets. */
const emptySemanticQuery = (): SemanticQuery =>
  createSemanticQuery({ rows: [], factorsOf: () => TRUE_FACTORS });

export { createSemanticQuery, emptySemanticQuery };
export type {
  LayerIdentity,
  LayerVisibilityReasonCode,
  LayerVisibilityRecord,
  LayerVisibilitySet,
  SemanticQuery,
  SemanticSources,
};
