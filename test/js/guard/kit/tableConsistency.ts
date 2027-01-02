// test/js/guard/kit/tableConsistency - one cross-check for the four declaration tables.
//
// The cache registry (G4), its exemptions, the derived-cache table and the
// multi-write storage table each answer a different question about the same
// production storage, and each has its own guard. Nothing compared them, so a
// storage could be classified in two tables with contradictory answers and
// stay green. This module owns that comparison: the one pair that must never
// overlap, and an explicit audit for the overlaps that are legitimate.
//
// Keys are the tables' exact `file|storage` strings. A table that renames a
// storage without the others is caught by its own stale check; a consistent
// rename across tables shows up here as a stale audit entry. A storage two
// tables spell differently is invisible to this comparison - each table's own
// validator remains the lower bound for that case.

/** A pair of declaration tables whose keys are compared. */
export type TablePair =
  "registry∩derived" | "exemptions∩storage" | "registry∩storage" | "derived∩storage";

/** One legitimate cross-table overlap: the pair, the `file|storage` key and
 *  why both tables may classify it. */
export type AuditedOverlap = {
  readonly pair: TablePair;
  readonly key: string;
  readonly reason: string;
};

/** The four declaration tables reduced to their `file|storage` keys. */
export type TableKeys = {
  readonly registry: readonly string[];
  readonly exemptions: readonly string[];
  readonly derived: readonly string[];
  readonly storage: readonly string[];
};

/** The legitimate overlaps at the current tree. Every entry must still exist
 *  (a gone overlap is stale), and a new overlap must be classified here before
 *  the guard accepts it. `exemptions∩derived` is deliberately absent: it is a
 *  contradiction, not an auditable overlap. */
const AUDITED_OVERLAPS: readonly AuditedOverlap[] = [
  {
    pair: "registry∩derived",
    key: "foliplus/js/core/layer/runtime/revisionStore.ts|revisions",
    reason:
      "G4 registers the WeakMap container; DERIVED owns its write funnels and one invalidation source",
  },
  {
    pair: "registry∩derived",
    key: "foliplus/js/core/layer/paint/canvasAlpha.ts|layerAlphas",
    reason:
      "G4 registers the WeakMap container; DERIVED pins setLayerAlpha as its write-through owner",
  },
  {
    pair: "registry∩derived",
    key: "foliplus/js/core/layer/runtime/capabilityProbe.ts|glyphCapableIcon",
    reason:
      "G4 registers the WeakMap container; DERIVED pins the immutable-per-icon invalidation",
  },
  {
    pair: "registry∩derived",
    key: "foliplus/js/core/layer/runtime/pane.ts|this.discoveryCache",
    reason:
      "G4 registers the instance Map; DERIVED pins invalidateDiscovery as its generation funnel",
  },
  {
    pair: "exemptions∩storage",
    key: "foliplus/js/control/LayerControl/domain/filterCache.ts|this.rows",
    reason:
      "G4 classifies the container as a derived memo owned by the filter cache; STORAGE owns its revision gate",
  },
  {
    pair: "exemptions∩storage",
    key: "foliplus/js/control/LayerControl/label/index.ts|this.planByLayer",
    reason:
      "G4 records label-renderer bookkeeping ownership; STORAGE pins commitPlan as its one writing funnel",
  },
  {
    pair: "exemptions∩storage",
    key: "foliplus/js/core/layer/runtime/change.ts|this.revisions",
    reason:
      "G4 records a revision registry that is not a derived cache; STORAGE pins the revision gate checked in publishIntent",
  },
  {
    pair: "registry∩storage",
    key: "foliplus/js/core/layer/runtime/layerRegistry.ts|this.byId",
    reason:
      "G4 registers the layer registry's id index as a deliberate cache; STORAGE pins commitItems as its one writing funnel",
  },
  {
    pair: "registry∩storage",
    key: "foliplus/js/core/layer/runtime/layerRegistry.ts|this.positionById",
    reason:
      "G4 registers the layer registry's position index as a deliberate cache; STORAGE pins commitItems as its one writing funnel",
  },
];

/** The pairs that are audited rather than forbidden. `registry∩exemptions` is
 *  owned by invariant-registry.test.ts ("keeps the registry and the exemption
 *  list disjoint") and is not repeated here. */
const PAIR_KEYS: Readonly<
  Record<TablePair, readonly [keyof TableKeys, keyof TableKeys]>
> = {
  "registry∩derived": ["registry", "derived"],
  "exemptions∩storage": ["exemptions", "storage"],
  "registry∩storage": ["registry", "storage"],
  "derived∩storage": ["derived", "storage"],
};

/** A reason is an explanation, never a classification label. Same floor as the
 *  multi-write declaration audit (multiWriteAudit.ts MIN_REASON = 40): one
 *  reason threshold across the declaration tables. */
const MIN_REASON = 40;

const intersect = (left: readonly string[], right: readonly string[]): string[] => {
  const rightSet = new Set(right);
  return left.filter(key => rightSet.has(key));
};

const duplicateKeys = (keys: readonly string[]): string[] => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return [...duplicates];
};

/** Every problem of the four tables taken together: the duplicate write keys
 *  no single table guard owns, the one contradictory classification, and any
 *  overlap that is unclassified or no longer real. Empty is green. */
const tableConsistencyProblems = (
  tables: TableKeys,
  overlaps: readonly AuditedOverlap[] = AUDITED_OVERLAPS,
): string[] => {
  const problems: string[] = [];

  // The only internal duplicate no other guard owns: cacheProblems checks the
  // registry and its exemptions, the storage declaration test checks its own
  // rows, and derived-caches.test.ts checks declaration names but not the
  // storages their writes name.
  for (const key of duplicateKeys(tables.derived)) {
    problems.push(`derived: duplicate write key ${key}`);
  }

  // The one contradiction: an exemption says "not a cache" while the derived
  // table declares the same storage a derived cache with an invalidation.
  for (const key of intersect(tables.exemptions, tables.derived)) {
    problems.push(
      `exemptions∩derived: ${key} is exempted but declared a derived cache`,
    );
  }

  const audited = new Set<string>();
  for (const entry of overlaps) {
    const id = `${entry.pair}|${entry.key}`;
    if (audited.has(id)) {
      problems.push(`${entry.pair}: duplicate audit entry ${entry.key}`);
    }
    audited.add(id);
    if (entry.reason.trim().length < MIN_REASON) {
      problems.push(`${entry.pair}: ${entry.key}: audited overlap needs a reason`);
    }
  }

  for (const pair of Object.keys(PAIR_KEYS) as TablePair[]) {
    const [left, right] = PAIR_KEYS[pair];
    const actual = intersect(tables[left], tables[right]);
    const allowed = overlaps
      .filter(entry => entry.pair === pair)
      .map(entry => entry.key);
    for (const key of actual) {
      if (!allowed.includes(key)) problems.push(`${pair}: unclassified overlap ${key}`);
    }
    for (const key of allowed) {
      if (!actual.includes(key)) problems.push(`${pair}: stale audit entry ${key}`);
    }
  }
  return problems;
};

export { AUDITED_OVERLAPS, tableConsistencyProblems };
