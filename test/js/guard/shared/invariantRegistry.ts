// test/js/guard/shared/invariantRegistry — the section 8 invariants, their owner guards, and the #5 scan.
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
import { codeOnly } from "./vocabulary-scan.js";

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
    invariant: "rejections return a reasonCode and no side effect",
    status: "guarded",
    guards: ["command-type-vocabulary"],
    reason:
      "A1 landed in #2043: dispatch returns a COMMAND_REJECTION member and the three rejection tests assert no port ran. the retired A1 card was deleted, not pending; the guard owns the vocabulary, the no-side-effect half is pinned by command/dispatch.test.ts",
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
      "row-identity has no injected or negative control; a probe is genuinely missing",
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
    file: "foliplus/js/core/layer/paintObservation.ts",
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

export {
  CURRENT_MILESTONE,
  INVARIANTS,
  MILESTONES,
  SHARED_PROBES,
  priorityChainViolations,
  probeProblems,
  validateInvariantRegistry,
};
export type { InvariantEntry };
