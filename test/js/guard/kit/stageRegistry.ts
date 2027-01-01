// test/js/guard/kit/stageRegistry — the stage table, its as-built status and owner guards.
//
// The design note's stage table is prose with a status column. Nothing ties
// it to the guard tree, so a stage can lose its owner or an unexplained gap can
// stay green. This module is the tracked table; the invariant-registry
// meta-guard validates it against the guard directory (no second guard file).
type StageId = "A" | "B" | "C" | "D" | "E" | "F";
type StageStatus = "done" | "partial" | "planned" | "accepted-residual";

/** One section 8 reference from a stage row: the invariant id, and - only when the
 *  stage covers it without sharing a guard - the design anchor and why. */
type StageInvariantRef = {
  readonly id: number;
  readonly residual?: { readonly designRef: string; readonly reason: string };
};

/** One stage-table row: the criterion, the as-built state and who owns it. */
type StageEntry = {
  readonly id: StageId;
  /** The stage table's independently verifiable criterion, one line. */
  readonly criteria: string;
  readonly status: StageStatus;
  /** Guard stems under test/js/guard that own this stage. */
  readonly ownerGuards: readonly string[];
  /** The command a reviewer runs to re-check the status. */
  readonly evidenceCommand: string;
  /** Why a non-done stage is not done; required unless status is done. */
  readonly gapReason?: string;
  /** The design-note anchor an accepted residual points at (design:<n>[.<n>]). */
  readonly designRef?: string;
  /** Section 8 invariants this stage delivers. The meta-guard checks each ref against
   *  the invariant table and this row's owner guards. */
  readonly invariantRefs: readonly StageInvariantRef[];
};

/** The stage table has six rows; the registry may not drop or invent one. */
const STAGE_IDS: readonly StageId[] = ["A", "B", "C", "D", "E", "F"];

/** The closed status vocabulary. */
const STAGE_STATUSES: readonly StageStatus[] = [
  "done",
  "partial",
  "planned",
  "accepted-residual",
];

/** Evidence commands must be real tools a reviewer can run. */
const EVIDENCE_COMMAND = /^(git grep|gh |node node_modules\/vitest|npm run )/;

/**
 * The stage table as data. Statuses are as-built at the current
 * head, not the plan's hopes: the design note's stage as-built paragraphs
 * carry the evidence for every non-done row.
 */
const STAGE_REGISTRY: readonly StageEntry[] = [
  {
    id: "A",
    criteria:
      "LayerDoc aggregates the order and persists once (layer_doc is the one record)",
    status: "done",
    ownerGuards: ["storage-key-vocabulary", "layerdoc-single-record"],
    invariantRefs: [{ id: 1 }],
    evidenceCommand:
      "git grep -n 'RECORD_VERSION' origin/main -- foliplus/js/core/layer/model/layerDoc/record.ts",
  },
  {
    id: "B",
    criteria: "resolve has one entry point and the View is frozen",
    status: "partial",
    ownerGuards: ["resolve-once"],
    invariantRefs: [{ id: 3 }],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/resolve-once.test.ts",
    gapReason:
      "single resolve and the frozen public view shell/lookup answer landed (#2198); deeper freeze is the accepted residual (design note 3.3)",
  },
  {
    id: "C",
    criteria: "apply runs the five-step pipeline and presence is command-ized",
    status: "done",
    ownerGuards: ["order-write-funnel", "assignment-schema", "command-type-vocabulary"],
    invariantRefs: [{ id: 4 }, { id: 8 }],
    evidenceCommand:
      "git grep -n applyCommand origin/main -- foliplus/js/control/LayerControl/controller.ts",
  },
  {
    id: "D",
    criteria: "dimensions are registered and read through one descriptor table",
    status: "partial",
    ownerGuards: ["dimension-registry"],
    invariantRefs: [
      {
        id: 5,
        residual: {
          designRef: "design:8.5",
          reason:
            "The stage D dimension registry is guarded by dimension-registry; the section 8 #5 priority-chain check belongs to the invariant-registry meta-guard; the two do not share an owner",
        },
      },
    ],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/dimension-registry.test.ts",
    gapReason:
      "the DimensionDescriptor table exists and read is required (#2208); 6 read rows still have module: null (owner module pending: the effective read lands in the next version's dimension-read batches); name is a documented non-read (doc-to-author value, not a panel read)",
  },
  {
    id: "E",
    criteria: "the kind registry drives rows and the group read path",
    status: "planned",
    ownerGuards: ["order-vocabulary"],
    invariantRefs: [{ id: 6 }],
    evidenceCommand:
      "git grep -n ORDER_KIND_DESCRIPTOR origin/main -- foliplus/js/core/layer/model/kind.ts",
    gapReason:
      "the group version is deferred by user ruling; the group read path has no guard mapping",
  },
  {
    id: "F",
    criteria: "the legacy order representations are deleted",
    status: "done",
    ownerGuards: ["order-source"],
    invariantRefs: [
      { id: 2 },
      {
        id: 11,
        residual: {
          designRef: "design:8.11",
          reason:
            "The stage F order source is guarded by order-source; the section 8 #11 DOM row order is guarded by row-order-invariance and panel-row-sequence; they do not overlap",
        },
      },
    ],
    evidenceCommand: "git grep -nE 'LayerRuntimeStore' origin/main -- foliplus/js",
  },
];

/** Section 8 invariants no stage delivers, with the design anchor and why. Every
 *  invariant id must be referenced by a stage row or listed here. */
const UNSTAGED_INVARIANTS: Readonly<
  Record<number, { readonly designRef: string; readonly reason: string }>
> = {
  7: {
    designRef: "design:8.7",
    reason:
      "a no-op has no persistence or events and can only be observed by apply-pipeline unit tests; there is no repo-wide guard, and it belongs to no stage",
  },
  9: {
    designRef: "design:8.9",
    reason:
      "row identity is covered by the row-identity guard; it is not part of any stage's delivery",
  },
  10: {
    designRef: "design:8.10",
    reason:
      "the nesting-depth clamp is covered by the nested-depth-clamp guard; it belongs to no stage",
  },
  12: {
    designRef: "design:8.12",
    reason:
      "the placement provenance vocabulary is covered by existing guards; it belongs to no stage",
  },
  13: {
    designRef: "design:8.13",
    reason:
      "assignment persistence is covered by the assignment-schema and order-write-funnel guards; it belongs to no stage",
  },
};

/** Validate the stage table. Returns human-readable problems; empty is green. */
const validateStageRegistry = (
  entries: readonly StageEntry[],
  guardExists: (stem: string) => boolean,
  guardRegistered: (stem: string) => boolean = () => true,
): string[] => {
  const problems: string[] = [];
  const ids = entries.map(entry => entry.id);
  for (const id of STAGE_IDS) {
    const seen = ids.filter(candidate => candidate === id).length;
    if (seen !== 1) problems.push(`${id}: expected exactly one row, found ${seen}`);
  }
  for (const entry of entries) {
    if (!STAGE_IDS.includes(entry.id)) {
      problems.push(`${entry.id}: not a stage-table id`);
    }
    if (entry.criteria.trim().length === 0) {
      problems.push(`${entry.id}: empty criteria`);
    }
    if (!STAGE_STATUSES.includes(entry.status)) {
      problems.push(`${entry.id}: unknown status ${String(entry.status)}`);
    }
    if (entry.status === "done" && entry.ownerGuards.length === 0) {
      problems.push(`${entry.id}: done without an owner guard`);
    }
    for (const guard of entry.ownerGuards) {
      if (!guardExists(guard)) {
        problems.push(`${entry.id}: missing guard ${guard}`);
      } else if (!guardRegistered(guard)) {
        problems.push(
          `${entry.id}: guard ${guard} is not registered in the toolchain guard`,
        );
      }
    }
    if (new Set(entry.ownerGuards).size !== entry.ownerGuards.length) {
      problems.push(`${entry.id}: duplicate owner guard`);
    }
    if (entry.status !== "done") {
      const reason = (entry.gapReason ?? "").trim();
      if (reason.length === 0) {
        problems.push(`${entry.id}: ${entry.status} without a gapReason`);
      } else if (reason.length < 20) {
        problems.push(`${entry.id}: gapReason shorter than 20 characters`);
      }
    }
    if (entry.status === "accepted-residual") {
      if (!/^design:\d+(\.\d+)*$/.test(entry.designRef ?? "")) {
        problems.push(`${entry.id}: accepted-residual without a design:<n> designRef`);
      }
    }
    const command = entry.evidenceCommand.trim();
    if (command.length === 0) {
      problems.push(`${entry.id}: empty evidenceCommand`);
    } else if (!EVIDENCE_COMMAND.test(command)) {
      problems.push(`${entry.id}: evidenceCommand must start with a known tool`);
    }
  }
  // One guard answers for one stage: two owners would mean a shared guard whose
  // failure neither stage can triage, and the stage table would read as double
  // coverage of the same evidence.
  const claimedBy = new Map<string, string[]>();
  for (const entry of entries) {
    for (const guard of entry.ownerGuards) {
      claimedBy.set(guard, [...(claimedBy.get(guard) ?? []), entry.id]);
    }
  }
  for (const [guard, owners] of claimedBy) {
    if (owners.length > 1) {
      problems.push(`${guard}: claimed by several stages ${owners.join(", ")}`);
    }
  }
  return problems;
};

export { STAGE_REGISTRY, UNSTAGED_INVARIANTS, validateStageRegistry };
export type { StageEntry, StageInvariantRef, StageStatus };
