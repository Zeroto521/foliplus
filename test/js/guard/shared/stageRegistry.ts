// test/js/guard/shared/stageRegistry — the stage table, its as-built status and owner guards.
//
// The design note's stage table is prose with a status column. Nothing ties
// it to the guard tree, so a stage can lose its owner or an unexplained gap can
// stay green. This module is the tracked table; the invariant-registry
// meta-guard validates it against the guard directory (no second guard file).
type StageId = "A" | "B" | "C" | "D" | "E" | "F";
type StageStatus = "done" | "partial" | "planned" | "accepted-residual";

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
    evidenceCommand:
      "git grep LEGACY_SUFFIXES origin/main -- foliplus/js/core/layer/model/layerDoc.ts",
  },
  {
    id: "B",
    criteria: "resolve has one entry point and the View is frozen",
    status: "partial",
    ownerGuards: ["resolve-once"],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/resolve-once.test.ts",
    gapReason:
      "single resolve and the frozen public view shell/lookup answer landed (#2198); deeper freeze is the accepted residual (design note 3.3)",
  },
  {
    id: "C",
    criteria: "apply runs the five-step pipeline and presence is command-ized",
    status: "partial",
    ownerGuards: ["order-write-funnel", "assignment-schema", "command-type-vocabulary"],
    evidenceCommand:
      "git grep -n applyCommand origin/main -- foliplus/js/control/LayerControl/controller.ts",
    gapReason:
      "intent writes go through the guarded writeIntent seam (#2177); style, fold and rename still write locally; #2214 flips the stage to done",
  },
  {
    id: "D",
    criteria: "dimensions are registered and read through one descriptor table",
    status: "partial",
    ownerGuards: ["dimension-registry"],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/dimension-registry.test.ts",
    gapReason:
      "the DimensionDescriptor table exists and read is required (#2208); 7 read rows still have module: null (no owning module yet)",
  },
  {
    id: "E",
    criteria: "the kind registry drives rows and the group read path",
    status: "planned",
    ownerGuards: ["order-vocabulary"],
    evidenceCommand:
      "git grep -n ORDER_KIND_DESCRIPTOR origin/main -- foliplus/js/core/layer/model/kind.ts",
    gapReason:
      "the group version is deferred by user ruling; the group read path has no guard mapping",
  },
  {
    id: "F",
    criteria: "the legacy order representations are deleted",
    status: "partial",
    ownerGuards: ["order-source"],
    evidenceCommand:
      "git grep -nE 'LayerOrder|folderLayout|arrangement|rerankRoots|groupByFolder' origin/main -- foliplus/js",
    gapReason:
      "LayerRuntimeStore is still on disk though the stage F assertion says deleted",
  },
];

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

export { STAGE_REGISTRY, validateStageRegistry };
export type { StageEntry, StageStatus };
