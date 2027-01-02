// test/js/guard/kit/invariantRegistry — the section 8 invariants, their owner guards, and the #5 scan.
//
// The design note lists 13 invariants with a guard idea per row. Nothing tied
// that list to the guard tree: a row could lose its guard and stay green
// because no test owned the mapping. This module is the tracked table; the
// invariant-registry meta-guard validates it against the guard directory and
// checks that every declared probe really reports.
//
// #5 (priority chains live only in the dimension registry) has no repo-wide
// scan of its own, so the same meta-guard derives one from this table: a line
// outside resolve/dimension/ that rebuilds a chain from two priority words, or
// that reads a priority value off layerInfo, is reported.
import { sourceFile } from "./ast.js";
import { CACHE_EXEMPTIONS, type CacheExemption } from "./cacheExemptions.js";
import { type StageEntry, UNSTAGED_INVARIANTS } from "./stageRegistry.js";
import { codeOnly } from "./vocabularyScan.js";
import ts from "typescript";

type InvariantStatus = "guarded" | "test-only" | "waived";

/** One section 8 row: the invariant, the guard(s) that own it, and how it is proven. */
type InvariantEntry = {
  readonly id: number;
  readonly invariant: string;
  readonly status: InvariantStatus;
  /** Stems under test/js/guard/ (a guard may own more than one invariant). */
  readonly guards: readonly string[];
  /** Probe registered in guardProbes.ts, when the guard has one. */
  readonly probe?: string;
  /** Why this guarded row has no probe; required when probe is absent. A row
   *  carries a probe or a probe waiver, never both. */
  readonly probeWaived?: string;
  /** Why an invariant is test-only or waived; required for both. */
  readonly reason?: string;
  /** Milestone by which a waiver or non-guarded row must be re-reviewed. A
   *  milestone label, never a date: the guard reads no clock. */
  readonly reviewUntil?: string;
  /** Real GitHub card tracking that re-review. */
  readonly reviewCard?: string;
};

/** The one table. Keep it in section 8 order. */
const INVARIANTS: readonly InvariantEntry[] = [
  {
    id: 1,
    invariant: "layer_doc is the one persisted record; legacy keys are delete-only",
    status: "guarded",
    guards: ["storage-key-vocabulary", "layerdoc-single-record"],
    probeWaived:
      "the owner guards carry their own negative controls; a probe would duplicate their injection",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 2,
    invariant: "derived structures are never read back as state",
    status: "guarded",
    guards: [
      "order-source",
      "row-order-invariance",
      "drag-row-source",
      "panel-row-sequence",
      "state-class-vocabulary",
    ],
    probeWaived:
      "order-source, row-order-invariance and state-class-vocabulary carry their own negative controls; drag-row-source and panel-row-sequence have none yet, so this row is only partially covered",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 3,
    invariant:
      "resolve has one control call site and dimension modules never re-aggregate",
    status: "guarded",
    guards: ["resolve-once", "dimension-registry", "effect-handler-table"],
    probeWaived:
      "resolve-once and dimension-registry already turn RED on a second resolve or a ghost seam",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 4,
    invariant: "doc writes go through apply; no direct layers/order assignment",
    status: "guarded",
    guards: [
      "order-source",
      "order-write-funnel",
      "derived-field-write-points",
      "revision-funnel",
      "aggregate-funnel-writes",
    ],
    probeWaived: "the write-funnel guards already inject second write points",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 5,
    invariant: "priority chains live only in the dimension registry",
    status: "guarded",
    guards: ["invariant-registry"],
    probe: "invariant-registry:priority-chain-reorg",
  },
  {
    id: 6,
    invariant: "kind behaviour lives only in its descriptor",
    status: "guarded",
    guards: ["order-vocabulary", "layer-kind-vocabulary"],
    probeWaived:
      "order-vocabulary and layer-kind-vocabulary already turn RED on injected drift",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 7,
    invariant: "a no-op produces no persist, event or rebuild",
    status: "test-only",
    guards: [],
    reason:
      "asserted by the apply-pipeline unit test (same doc reference returns null, ports are never called); no repo-wide guard can observe a no-op",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 8,
    invariant: "rejections return a reason and no side effect",
    status: "guarded",
    guards: ["command-type-vocabulary"],
    reason:
      "A1 landed in #2043: dispatch returns a LAYER_REASON member and the three rejection tests assert no port ran. the retired A1 card was deleted, not pending; the guard owns the vocabulary, the no-side-effect half is pinned by command/dispatch.test.ts",
    probeWaived:
      "command-type-vocabulary turns RED on raw rejection vocabulary; the no-port half is a unit-test assertion a guard probe cannot observe",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 9,
    invariant: "row identity has one source (.foliplus-row)",
    status: "guarded",
    guards: ["row-identity"],
    probeWaived:
      "row-identity is a jsdom integration assertion with an R6 RED marker; it exposes no injectable pure checker, so a probe would duplicate the DOM assertions. Kept guarded with this dated waiver (plan A's test-only downgrade would drop a real owner guard)",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 10,
    invariant:
      "projected rows stop at nested depth 2; deeper docs clamp without dropping layers",
    status: "guarded",
    guards: ["nested-depth-clamp"],
    probe: "nested-depth-clamp:over-depth-input",
  },
  {
    id: 11,
    invariant: "DOM row order equals View.rows; DOM is an id read face only",
    status: "guarded",
    guards: ["row-order-invariance", "panel-row-sequence"],
    probeWaived: "row-order-invariance already injects a mismatched row order",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
  {
    id: 12,
    invariant:
      "placement provenance vocabulary is unique (author/declared/intent; none is the unset sentinel)",
    status: "guarded",
    guards: [
      "placement-provenance",
      "provenance-vocabulary",
      "assignment-schema",
      "style-provenance-literal",
    ],
    probe: "style-provenance-literal:bare-literal",
  },
  {
    id: 13,
    invariant: "OrderNode.assignment persists three values with one write entry",
    status: "guarded",
    guards: ["assignment-schema", "order-write-funnel"],
    probeWaived: "assignment-schema and order-write-funnel already inject drift",
    reviewUntil: "v1.1",
    reviewCard: "#1776",
  },
];

/** Ordered milestones, earliest first. A waiver expires once the current
 *  milestone reaches its index - a later milestone cannot let an older waiver
 *  silently pass again. There is no clock in the guard. */
const MILESTONES = ["v0.5", "v1.1", "v2.0"] as const;

/** The milestone this checkout is on. Advance it when a milestone ships. */
const CURRENT_MILESTONE = "v0.5";

/** Probes that are deliberately not referenced by a section 8 row. A probe
 *  here must still be registered (stale entries fail inside probeProblems)
 *  and needs a reason; a row that starts referencing one must remove it. */
const SHARED_PROBES: Readonly<Record<string, string>> = {
  "author-name-single-write:second-write":
    "owned by the author-name guard's own hygiene; no section 8 row names it",
};

/** section 8 has 13 rows; the registry may not drop or invent one. */
const INVARIANT_IDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

/** Validate the table itself. Returns human-readable problems; empty is green. */
const validateInvariantRegistry = (
  entries: readonly InvariantEntry[],
  guardExists: (stem: string) => boolean,
  currentMilestone: string = CURRENT_MILESTONE,
): string[] => {
  const problems: string[] = [];
  // An unknown current label makes `now = -1` below, which silently skips every
  // waiver expiry check; the label must be one of the ordered milestones.
  if (!(MILESTONES as readonly string[]).includes(currentMilestone)) {
    problems.push(`CURRENT_MILESTONE ${currentMilestone} is not a MILESTONES entry`);
  }
  const ids = entries.map(entry => entry.id);
  for (const id of INVARIANT_IDS) {
    const seen = ids.filter(candidate => candidate === id).length;
    if (seen !== 1) problems.push(`#${id}: expected exactly one row, found ${seen}`);
  }
  for (const entry of entries) {
    if (!INVARIANT_IDS.includes(entry.id)) {
      problems.push(`#${entry.id}: not a section 8 invariant`);
    }
    if (entry.invariant.trim().length === 0) {
      problems.push(`#${entry.id}: empty invariant text`);
    }
    if (entry.status === "guarded") {
      if (entry.guards.length === 0) {
        problems.push(`#${entry.id}: guarded without an owner guard`);
      }
      for (const guard of entry.guards) {
        if (!guardExists(guard)) problems.push(`#${entry.id}: missing guard ${guard}`);
      }
      if (new Set(entry.guards).size !== entry.guards.length) {
        problems.push(`#${entry.id}: duplicate guard in its own list`);
      }
    } else if ((entry.reason ?? "").trim().length === 0) {
      problems.push(`#${entry.id}: ${entry.status} without a reason`);
    }
    if (entry.probe !== undefined) {
      if (entry.status !== "guarded") {
        problems.push(`#${entry.id}: probe on a non-guarded row`);
      }
      if (entry.probe.trim().length === 0) {
        problems.push(`#${entry.id}: empty probe name`);
      }
    }
    if (entry.probe !== undefined && entry.probeWaived !== undefined) {
      problems.push(`#${entry.id}: probe and probeWaived are mutually exclusive`);
    }
    if (entry.probeWaived !== undefined) {
      if (entry.status !== "guarded") {
        problems.push(`#${entry.id}: probeWaived on a non-guarded row`);
      }
      if (entry.probeWaived.trim().length === 0) {
        problems.push(`#${entry.id}: probeWaived needs a reason`);
      }
    }
    if (
      entry.status === "guarded" &&
      entry.probe === undefined &&
      entry.probeWaived === undefined
    ) {
      problems.push(`#${entry.id}: guarded without a probe or a probe waiver`);
    }
    // Debt rows (waived or not guarded) carry a milestone and a real card:
    // a reason alone lets the waiver live forever.
    if (entry.probeWaived !== undefined || entry.status !== "guarded") {
      if ((entry.reviewUntil ?? "").trim().length === 0) {
        problems.push(`#${entry.id}: waiver without a review milestone`);
      }
      if (!/^#\d+$/.test(entry.reviewCard ?? "")) {
        problems.push(`#${entry.id}: review card must be a real GitHub id`);
      }
    }
    if (entry.reviewUntil !== undefined) {
      const due = MILESTONES.indexOf(entry.reviewUntil as (typeof MILESTONES)[number]);
      const now = MILESTONES.indexOf(currentMilestone as (typeof MILESTONES)[number]);
      if (due < 0) {
        problems.push(`#${entry.id}: unknown review milestone ${entry.reviewUntil}`);
      } else if (now >= 0 && due <= now) {
        problems.push(
          `#${entry.id}: review milestone ${entry.reviewUntil} is due (current ${currentMilestone}); re-review the waiver`,
        );
      }
    }
  }
  return problems;
};

/** Every declared probe must exist exactly once among the registered probes. */
const probeProblems = (
  entries: readonly InvariantEntry[],
  registered: readonly string[],
  shared: Readonly<Record<string, string>> = SHARED_PROBES,
): string[] => {
  const problems: string[] = [];
  const referenced = new Set<string>();
  for (const entry of entries) {
    if (entry.probe === undefined) continue;
    referenced.add(entry.probe);
    const seen = registered.filter(name => name === entry.probe).length;
    if (seen !== 1) {
      problems.push(
        `#${entry.id}: probe ${entry.probe} registered ${seen} times, expected 1`,
      );
    }
  }
  // Reverse direction: a registered probe no row names is dead weight, or a
  // shared probe that must say why. A row that adopts a shared probe retires
  // the shared entry, so the two lists cannot disagree.
  for (const name of registered) {
    const reason = shared[name];
    if (referenced.has(name)) {
      if (reason !== undefined) {
        problems.push(
          `shared probe ${name} is referenced by a row; remove the shared entry`,
        );
      }
      continue;
    }
    if (reason === undefined) {
      problems.push(`probe ${name} is registered but no invariant row references it`);
    } else if (reason.trim().length === 0) {
      problems.push(`shared probe ${name} needs a reason`);
    }
  }
  for (const name of Object.keys(shared)) {
    if (!registered.includes(name)) {
      problems.push(`shared probe ${name} is stale: not registered`);
    }
  }
  return problems;
};

/** The priority words a hand-written chain is assembled from. */
const PRIORITY_WORD = [/\bintent\b/, /\bdeclared\b/, /\bauthorDefault\b/] as const;

/** The one place a priority chain may be implemented. */
const DIMENSION_SEAM = "/resolve/dimension/";

/** An owner that keeps one adapter chain by design (section 5.2.1). */
type OwnerChain = {
  readonly file: string;
  readonly anchor: string;
  readonly expected: number;
  readonly reason: string;
};

/** The only chains allowed outside the dimension seam, count-exact. */
const OWNER_CHAINS: readonly OwnerChain[] = [
  {
    file: "foliplus/js/core/layer/paint/observation.ts",
    anchor: "return input.declared() ?? input.authorDefault ?? 1;",
    expected: 1,
    reason:
      "section 5.2.1 adapter form: the opacity owner keeps the chain; resolve/dimension/opacity only forwards",
  },
];

const occurrences = (text: string, needle: string): number =>
  text.split(needle).length - 1;

/** Join continuation lines so a chain split over lines is still one statement. */
const statementsOf = (lines: readonly string[]): { text: string; line: number }[] => {
  const out: { text: string; line: number }[] = [];
  let joined = "";
  let start = 0;
  lines.forEach((line, index) => {
    if (joined.length === 0) start = index;
    joined = joined.length === 0 ? line : `${joined} ${line.trim()}`;
    const next = lines[index + 1] ?? "";
    if (!/\?\?\s*$/.test(line) && !/^\s*\?\?/.test(next)) {
      out.push({ text: joined, line: start + 1 });
      joined = "";
    }
  });
  if (joined.length > 0) out.push({ text: joined, line: start + 1 });
  return out;
};

/**
 * Report priority-chain rebuilds in one source file. Comments are stripped
 * first; the dimension read seams are exempt because owning the chain is their
 * job. A logical statement that mentions two priority words is reported unless
 * it is the one allowlisted owner chain, and a layerInfo read is always
 * reported. The owner allowlist is count-exact: a chain that disappears and a
 * second one that appears both fail.
 */
const priorityChainViolations = (source: string, relPath: string): string[] => {
  const path = relPath.replace(/\\/g, "/");
  if (path.includes(DIMENSION_SEAM)) return [];
  const violations: string[] = [];
  const code = codeOnly(source);
  const owner = OWNER_CHAINS.find(entry => entry.file === path);
  for (const statement of statementsOf(code.split(/\r?\n/))) {
    if (!statement.text.includes("??")) continue;
    const where = `${path}:${statement.line}`;
    if (/\?\?\s*layerInfo\./.test(statement.text)) {
      violations.push(`${where}: priority chain reads layerInfo`);
    }
    const words = PRIORITY_WORD.filter(pattern => pattern.test(statement.text)).length;
    if (words < 2) continue;
    if (owner !== undefined && statement.text.includes(owner.anchor)) continue;
    violations.push(`${where}: priority chain rebuilt outside the dimension registry`);
  }
  if (owner !== undefined) {
    const found = occurrences(code, owner.anchor);
    if (found !== owner.expected) {
      violations.push(
        `${path}: owner chain allowlist stale: expected ${owner.expected}, found ${
          found
        }`,
      );
    }
  }
  return violations;
};

/** The guard mode of one section 8 row: its owner guard stems when guarded, else a
 *  named mode that only an explicit stage residual can satisfy. */
const modeOf = (row: InvariantEntry): readonly string[] =>
  row.status === "guarded" ? row.guards : [`test-only:#${row.id}`];

/** A design-note anchor: design:8, design:8.5, design:11.3.1 (the same
 *  vocabulary StageEntry.designRef uses). */
const STAGE_DESIGN_REF = /^design:\d+(\.\d+)*$/;

/**
 * Check the section 11 stage table's section 8 references against the invariant table.
 *
 * For every stage ref: the id exists (I1), is not repeated in the stage (I2),
 * and either shares an owner guard with the section 8 row or carries a residual note.
 * A residual must name a design anchor and a real reason (I4) and must not be
 * stale (I5). In reverse, every section 8 row is referenced by a stage or explicitly
 * listed as unstaged (I6). A done stage may not be empty (I7), and a ref id is
 * an integer (I8).
 */
const validateStageInvariantRefs = (
  stages: readonly StageEntry[],
  invariants: readonly InvariantEntry[],
  unstaged: Readonly<
    Record<number, { readonly designRef: string; readonly reason: string }>
  > = UNSTAGED_INVARIANTS,
): string[] => {
  const problems: string[] = [];
  const rows = new Map(invariants.map(row => [row.id, row]));
  const referenced = new Set<number>();
  for (const stage of stages) {
    const seen = new Set<number>();
    for (const ref of stage.invariantRefs) {
      if (!Number.isInteger(ref.id)) {
        problems.push(
          `${stage.id}: invariant ref ${String(ref.id)} is not an integer id`,
        );
        continue;
      }
      const row = rows.get(ref.id);
      if (!row) {
        problems.push(`${stage.id}: invariant #${ref.id} does not exist`);
        continue;
      }
      if (seen.has(ref.id)) {
        problems.push(`${stage.id}: invariant #${ref.id} referenced twice`);
      }
      seen.add(ref.id);
      referenced.add(ref.id);
      const shared = modeOf(row).some(guard => stage.ownerGuards.includes(guard));
      if (ref.residual === undefined) {
        if (!shared) {
          problems.push(
            `${stage.id}: invariant #${ref.id} shares no owner guard and has no residual`,
          );
        }
        continue;
      }
      if (!STAGE_DESIGN_REF.test(ref.residual.designRef)) {
        problems.push(
          `${stage.id}: invariant #${ref.id} residual designRef must be design:<n>[.<n>]`,
        );
      }
      if (ref.residual.reason.trim().length < 20) {
        problems.push(
          `${stage.id}: invariant #${ref.id} residual reason shorter than 20 characters`,
        );
      }
      if (shared) {
        problems.push(
          `${stage.id}: invariant #${ref.id} residual is stale: an owner guard already covers it`,
        );
      }
    }
    if (stage.status === "done" && stage.invariantRefs.length === 0) {
      problems.push(`${stage.id}: done stage references no invariant`);
    }
  }
  for (const row of invariants) {
    if (referenced.has(row.id)) continue;
    const waiver = unstaged[row.id];
    if (!waiver) {
      problems.push(
        `#${row.id}: invariant is not referenced by any stage and not in UNSTAGED_INVARIANTS`,
      );
      continue;
    }
    if (!STAGE_DESIGN_REF.test(waiver.designRef)) {
      problems.push(`#${row.id}: unstaged designRef must be design:<n>[.<n>]`);
    }
    if (waiver.reason.trim().length < 20) {
      problems.push(`#${row.id}: unstaged reason shorter than 20 characters`);
    }
  }
  for (const id of Object.keys(unstaged)) {
    if (referenced.has(Number(id))) {
      problems.push(`#${id}: listed as unstaged but referenced by a stage`);
    }
  }
  return problems;
};

// ---------------------------------------------------------------------------
// The layer-scope cache registry (G4).
//
// The section 8 table answers "does every invariant have an owner". This
// answers the adjacent question for mutable caches: every module-level or
// instance mutable container in the layer-scope tree is either a registered
// cache (owner + one invalidation source) or an explicit exemption with a
// reason. A container with neither is invisible to the guard - exactly the
// state a second invalidation source grows in. Registered rows name the cache,
// its owner and what invalidates it; the scanner below is the only mechanism.

/** One registered mutable cache: what it is, who owns it, what invalidates it. */
type CacheEntry = {
  /** "repo-relative file|storage" of the container. */
  readonly cache: string;
  /** The module or declaration that owns the container's lifetime and writes. */
  readonly owner: string;
  /** The one thing that makes a cached answer stop being trusted. */
  readonly invalidate: string;
};

/** The layer-scope tree this registry speaks for (not the whole foliplus/js). */
const CACHE_SCOPE = [
  "foliplus/js/core/layer/",
  "foliplus/js/control/LayerControl/",
] as const;

const inCacheScope = (file: string): boolean =>
  CACHE_SCOPE.some(prefix => file.startsWith(prefix));

/** The deliberate caches. Rows shared with the declaration table in
 *  derivedCaches.ts are cross-checked by tableConsistency (registry∩derived
 *  exact, audited in AUDITED_OVERLAPS); the rest are containers only this
 *  registry classifies. */
const CACHE_REGISTRY: readonly CacheEntry[] = [
  {
    cache: "foliplus/js/core/layer/runtime/layerLookup.ts|lookups",
    owner: "layerLookup",
    invalidate: "registerLayerLookup replaces the per-map entry (WeakMap keyed by map)",
  },
  {
    cache: "foliplus/js/core/layer/runtime/revisionStore.ts|revisions",
    owner: "revisionStore",
    invalidate: "the single revision funnel (bump/drop)",
  },
  {
    cache: "foliplus/js/core/layer/runtime/contentChange.ts|this.queued",
    owner: "ContentChangeChannel",
    invalidate: "the drain deletes each id after it is processed",
  },
  {
    cache: "foliplus/js/core/layer/paint/canvasAlpha.ts|layerAlphas",
    owner: "canvasAlpha",
    invalidate: "setLayerAlpha (write-through)",
  },
  {
    cache: "foliplus/js/core/layer/runtime/capabilityProbe.ts|glyphCapableIcon",
    owner: "glyphCapableIcon",
    invalidate: "immutable per authored icon instance",
  },
  {
    cache: "foliplus/js/core/layer/resolve/filterEval.ts|compiledCache",
    owner: "compiledFilter",
    invalidate: "keyed by the filter source text",
  },
  {
    cache: "foliplus/js/core/layer/resolve/filterFeature.ts|memoByFeatures",
    owner: "filterLeafMemo",
    invalidate: "invalidateFilterLeafSet",
  },
  {
    cache: "foliplus/js/core/layer/resolve/tree.ts|declIndexCache",
    owner: "declIndex",
    invalidate: "immutable per order-doc object",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/listPanel/list.ts|viewIndexByView",
    owner: "viewIndex",
    invalidate: "immutable per frozen View object",
  },
  {
    // Declared as a derived cache in derivedCaches.ts (generation-funneled);
    // registering it here keeps the two tables from classifying it twice.
    cache: "foliplus/js/core/layer/runtime/pane.ts|this.discoveryCache",
    owner: "discoveryCache",
    invalidate:
      "invalidateDiscovery (generation bump; every entry carries its generation)",
  },
  {
    cache: "foliplus/js/core/layer/model/filterAst.ts|deeplyFrozenFilters",
    owner: "deepFreezeFilter",
    invalidate:
      "per-AST identity: weak membership records roots already deep-frozen; the AST lifetime bounds the entry",
  },
  {
    cache: "foliplus/js/core/layer/api.ts|layerControls",
    owner: "registerLayerControl / unregisterLayerControl",
    invalidate: "per-map owner: cleared only by the owner that registered it",
  },
  {
    cache: "foliplus/js/core/layer/api.ts|stubApis",
    owner: "ensureLayerApi",
    invalidate: "minted stub identities: entries die with the API object",
  },
  {
    cache: "foliplus/js/core/layer/runtime/layerRegistry.ts|this.byId",
    owner: "commitItems",
    invalidate: "every commitItems rebuild replaces it from the committed list",
  },
  {
    cache: "foliplus/js/core/layer/runtime/layerRegistry.ts|this.positionById",
    owner: "commitItems",
    invalidate: "every commitItems rebuild replaces it from the committed list",
  },
];

type CacheContainer = {
  /** "repo-relative file|storage". */
  readonly cache: string;
  readonly kind: "module" | "instance";
};

const MUTABLE_CONTAINERS = new Set(["Map", "WeakMap", "Set", "WeakSet"]);

/** A container that starts empty is mutable state; one built from a literal is
 *  a lookup table the code never writes. */
const isMutableContainer = (expr: ts.Expression): boolean => {
  if (!ts.isNewExpression(expr)) return false;
  if (!MUTABLE_CONTAINERS.has(expr.expression.getText())) return false;
  return expr.arguments === undefined || expr.arguments.length === 0;
};

/** Module-level and instance mutable containers in one source file. Instance
 *  containers are found both as initialised property declarations and as
 *  `this.x = new Map()` assignments (the constructor-assignment spelling a
 *  declaration-only scan missed). */
const containersIn = (file: string, source: string): CacheContainer[] => {
  const sf = sourceFile(file, source);
  const out: CacheContainer[] = [];
  const seen = new Set<string>();
  const push = (cache: string, kind: CacheContainer["kind"]): void => {
    if (seen.has(cache)) return;
    seen.add(cache);
    out.push({ cache, kind });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableStatement(node) && node.parent === sf) {
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
        if (!isMutableContainer(decl.initializer)) continue;
        push(`${file}|${decl.name.text}`, "module");
      }
    }
    if (
      ts.isPropertyDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      isMutableContainer(node.initializer)
    ) {
      push(`${file}|this.${node.name.text}`, "instance");
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isIdentifier(node.left.name) &&
      isMutableContainer(node.right)
    ) {
      push(`${file}|this.${node.left.name.text}`, "instance");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** Every mutable container the registry speaks for, in one pass. */
const cacheContainers = (sources: Record<string, string>): CacheContainer[] =>
  Object.entries(sources)
    .filter(([file]) => inCacheScope(file))
    .flatMap(([file, source]) => containersIn(file, source));

/** Unregistered containers, stale registry rows, stale exemptions and duplicates. */
const cacheProblems = (
  containers: readonly CacheContainer[],
  registry: readonly CacheEntry[] = CACHE_REGISTRY,
  exemptions: readonly CacheExemption[] = CACHE_EXEMPTIONS,
): string[] => {
  const problems: string[] = [];
  const registered = new Set<string>();
  for (const entry of registry) {
    if (registered.has(entry.cache)) {
      problems.push(`${entry.cache}: duplicate registry entry`);
    }
    if (entry.owner.trim().length === 0) {
      problems.push(`${entry.cache}: registry entry needs an owner`);
    }
    if (entry.invalidate.trim().length === 0) {
      problems.push(`${entry.cache}: registry entry needs an invalidation source`);
    }
    registered.add(entry.cache);
  }
  const exempt = new Map<string, CacheExemption>();
  for (const entry of exemptions) {
    if (exempt.has(entry.cache)) problems.push(`${entry.cache}: duplicate exemption`);
    if (registered.has(entry.cache)) {
      problems.push(`${entry.cache}: both registered and exempt`);
    }
    if (entry.reason.trim().length < 20) {
      problems.push(`${entry.cache}: exemption needs a reason`);
    }
    exempt.set(entry.cache, entry);
  }
  const found = new Set(containers.map(container => container.cache));
  for (const cache of found) {
    if (!registered.has(cache) && !exempt.has(cache)) {
      problems.push(`${cache}: cache container is neither registered nor exempt`);
    }
  }
  for (const cache of registered) {
    if (!found.has(cache)) problems.push(`${cache}: stale registry entry`);
  }
  for (const cache of exempt.keys()) {
    if (!found.has(cache)) problems.push(`${cache}: stale exemption`);
  }
  return problems;
};

export {
  CACHE_REGISTRY,
  CURRENT_MILESTONE,
  INVARIANTS,
  MILESTONES,
  SHARED_PROBES,
  cacheContainers,
  cacheProblems,
  priorityChainViolations,
  probeProblems,
  validateStageInvariantRefs,
  validateInvariantRegistry,
};
export type { CacheContainer, CacheEntry, CacheExemption, InvariantEntry };
