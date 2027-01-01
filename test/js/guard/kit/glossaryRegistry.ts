// test/js/guard/kit/glossaryRegistry - the tracked copy of the section 16.1 glossary.
//
// The design note's glossary is prose; this table is its machine copy so the
// meta-guard can ask "does every term still name a real owner symbol and a real
// guard" and "is any term or owner defined twice". A row is one concept:
// owner is `<module relative to foliplus/js>:<exported symbol>`, guard is a stem
// under test/js/guard. Rows with no code entity carry a status and a reason
// instead of an owner.

type GlossaryFamily =
  | "provenance"
  | "structure"
  | "command"
  | "projection"
  | "presence"
  | "identity"
  | "lifecycle";

type GlossaryStatus = "defined" | "missing" | "planned" | "drift";

type GlossaryEntry = {
  /** The glossary term as section 16.1 spells it: one concept, no slash. */
  readonly term: string;
  readonly family: GlossaryFamily;
  /** `<module>:<Symbol>` of the authoritative constant or type. */
  readonly owner?: string;
  /** Guard stem under test/js/guard that protects the vocabulary. */
  readonly guard?: string;
  readonly status: GlossaryStatus;
  /** Why a row is missing/planned/drift, or what the owner means. */
  readonly reason?: string;
};

const GLOSSARY_FAMILIES: readonly GlossaryFamily[] = [
  "provenance",
  "structure",
  "command",
  "projection",
  "presence",
  "identity",
  "lifecycle",
];

const GLOSSARY_STATUS: readonly GlossaryStatus[] = [
  "defined",
  "missing",
  "planned",
  "drift",
];

/** Anti-vacuous floors: a table that loses most of its rows must fail. */
const GLOSSARY_FLOOR = {
  rows: 20,
  families: 7,
  defined: 10,
  owners: 15,
} as const;

const GLOSSARY: readonly GlossaryEntry[] = [
  {
    term: "declaration",
    family: "provenance",
    owner: "core/layer/model/filterIntent.ts:FILTER_SOURCE",
    guard: "provenance-vocabulary",
    status: "drift",
    reason:
      "FILTER_SOURCE is the filter namespace, not the author/declared/intent provenance family",
  },
  {
    term: "author",
    family: "provenance",
    owner: "core/layer/const.ts:STYLE_PROVENANCE",
    guard: "provenance-vocabulary",
    status: "defined",
  },
  {
    term: "declared",
    family: "provenance",
    owner: "core/layer/model/doc.ts:PLACEMENT_SOURCE",
    guard: "placement-provenance",
    status: "defined",
  },
  {
    term: "intent",
    family: "provenance",
    owner: "core/layer/intent.ts:INTENT",
    guard: "provenance-vocabulary",
    status: "defined",
  },
  {
    term: "role",
    family: "structure",
    owner: "core/layer/const.ts:ROLE",
    guard: "role-vocabulary",
    status: "defined",
  },
  {
    term: "kind",
    family: "structure",
    owner: "core/layer/model/kind.ts:ORDER_KIND",
    guard: "order-vocabulary",
    status: "defined",
  },
  {
    term: "layer kind",
    family: "structure",
    owner: "core/layer/const.ts:LAYER_KIND",
    guard: "layer-kind-vocabulary",
    status: "defined",
  },
  {
    term: "dimension",
    family: "structure",
    owner: "core/layer/command/dimensionRegistry.ts:DIMENSION_REGISTRY",
    guard: "dimension-registry",
    status: "defined",
  },
  {
    term: "branch",
    family: "structure",
    owner: "core/layer/model/type.ts:BranchKind",
    guard: "order-vocabulary",
    status: "defined",
  },
  {
    term: "command",
    family: "command",
    owner: "core/layer/command/dispatch.ts:COMMAND_TYPES",
    guard: "command-type-vocabulary",
    status: "defined",
  },
  {
    term: "reason code",
    family: "command",
    owner: "core/layer/query/public.ts:LAYER_REASON",
    guard: "command-type-vocabulary",
    status: "defined",
  },
  {
    term: "effect",
    family: "command",
    owner: "core/layer/command/effect.ts:runEffects",
    guard: "effect-handler-table",
    status: "drift",
    reason: "the effect handler table is private; runEffects is the only exported face",
  },
  {
    term: "view",
    family: "projection",
    owner: "core/layer/resolve/view.ts:OrderView",
    guard: "resolve-once",
    status: "drift",
    reason: "the View field list and its freeze rules changed after the readonly batch",
  },
  {
    term: "projection",
    family: "projection",
    owner: "core/layer/resolve/tree.ts:ResolvedView",
    guard: "row-order-invariance",
    status: "defined",
  },
  {
    term: "resolve",
    family: "projection",
    owner: "core/layer/resolve/view.ts:resolveOrderView",
    guard: "resolve-once",
    status: "defined",
  },
  {
    term: "tombstone",
    family: "presence",
    owner: "core/layer/model/type.ts:OrderNode",
    guard: "layerdoc-single-record",
    status: "defined",
  },
  {
    term: "dormant",
    family: "presence",
    status: "missing",
    reason: "a doc node with no registry entry; only comment prose names it",
  },
  {
    term: "suppressed",
    family: "presence",
    status: "drift",
    reason:
      "two definitions: the family name here and the fold/role reasons in the design",
  },
  {
    term: "renamedFrom",
    family: "identity",
    guard: "author-name-single-write",
    status: "planned",
    reason: "the code has renamedNames instead; renamedFrom has no symbol",
  },
  {
    term: "declaration order",
    family: "lifecycle",
    owner: "core/layer/model/default.ts:defaultDoc",
    guard: "order-source",
    status: "defined",
  },
  {
    term: "doc",
    family: "structure",
    owner: "core/layer/model/type.ts:OrderDoc",
    guard: "layerdoc-single-record",
    status: "defined",
  },
  {
    // Capitalized because section 16.1 names the concept "Source"; it is not a class.
    term: "Source",
    family: "provenance",
    status: "missing",
    reason:
      "three write inputs (doc, declarations, runtime facts) with no single owning symbol",
  },
  {
    term: "authorName",
    family: "identity",
    guard: "author-name-single-write",
    status: "drift",
    reason:
      "a field of `LayerRecord.authorName` (model/type.ts), not a symbol of its own; `OrderNode` has no authorName",
  },
  {
    term: "name",
    family: "identity",
    guard: "author-name-single-write",
    status: "drift",
    reason:
      "a field of `LayerRecord.name` (model/type.ts) and `OrderNode.name` (model/type.ts), not an exported symbol",
  },
];

/** Every problem with one glossary copy: closed vocabularies, owner and guard
 *  resolution, the defined/missing obligations, duplicate definitions and the
 *  anti-vacuous floors. Pure: the two resolvers are injected. */
const glossaryProblems = (
  rows: readonly GlossaryEntry[] = GLOSSARY,
  ownerExists: (owner: string) => boolean = () => true,
  guardExists: (stem: string) => boolean = () => true,
): string[] => {
  const problems: string[] = [];
  const terms = new Set<string>();
  const ownerFamily = new Map<string, GlossaryFamily>();
  let defined = 0;
  let resolvedOwners = 0;
  for (const row of rows) {
    const term = row.term.trim().toLowerCase();
    if (terms.has(term)) problems.push(`${row.term}: duplicate term`);
    terms.add(term);
    if (!GLOSSARY_FAMILIES.includes(row.family)) {
      problems.push(`${row.term}: unknown family ${row.family}`);
    }
    if (!GLOSSARY_STATUS.includes(row.status)) {
      problems.push(`${row.term}: unknown status ${row.status}`);
    }
    if (row.owner !== undefined) {
      if (!ownerExists(row.owner)) {
        problems.push(`${row.term}: owner ${row.owner} does not resolve`);
      } else {
        resolvedOwners += 1;
      }
      const family = ownerFamily.get(row.owner);
      if (family !== undefined && family !== row.family) {
        problems.push(`${row.term}: owner ${row.owner} is defined in several families`);
      }
      ownerFamily.set(row.owner, row.family);
    }
    if (row.guard !== undefined && !guardExists(row.guard)) {
      problems.push(`${row.term}: guard ${row.guard} is not on disk`);
    }
    if (row.status === "defined") {
      defined += 1;
      if (row.owner === undefined) {
        problems.push(`${row.term}: defined without an owner`);
      }
      if (row.guard === undefined) {
        problems.push(`${row.term}: defined without a guard`);
      }
    } else if ((row.reason ?? "").trim().length < 20) {
      problems.push(`${row.term}: ${row.status} needs a reason`);
    }
  }
  if (rows.length < GLOSSARY_FLOOR.rows) {
    problems.push(`table has ${rows.length} rows (< ${GLOSSARY_FLOOR.rows})`);
  }
  const families = new Set(
    rows.map(row => row.family).filter(f => GLOSSARY_FAMILIES.includes(f)),
  );
  if (families.size < GLOSSARY_FLOOR.families) {
    problems.push(
      `table covers ${families.size} families (< ${GLOSSARY_FLOOR.families})`,
    );
  }
  if (defined < GLOSSARY_FLOOR.defined) {
    problems.push(`table has ${defined} defined rows (< ${GLOSSARY_FLOOR.defined})`);
  }
  if (resolvedOwners < GLOSSARY_FLOOR.owners) {
    problems.push(
      `table resolves ${resolvedOwners} owners (< ${GLOSSARY_FLOOR.owners})`,
    );
  }
  return problems;
};

export { GLOSSARY, GLOSSARY_FAMILIES, GLOSSARY_STATUS, glossaryProblems };
export type { GlossaryEntry, GlossaryFamily, GlossaryStatus };
