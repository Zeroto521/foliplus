// test/js/guard/shared/stageRegistry - the section 11 stage table as checked data.
//
// The design note's section 11 lists six delivery stages (A-F) with a status
// column that used to be prose: code and document evolved apart with nothing
// comparing them. This module is the machine-readable half: one row per stage
// carrying the note's criterion, the as-built status, the guards that own it,
// a command a reviewer runs to re-check it, and - unless the stage is done -
// why it is not. The meta-guard (test/js/guard/invariant-registry.test.ts)
// validates the rows against the guard tree on disk; the status values are
// as-built judgements and must be re-derived, never copied as fact.
//
// Kept beside invariantRegistry (same shared directory, same meta-guard, same
// guard-stem set) instead of inside it: that file is at the support-file size
// limit, and this is a second table for a second design-note section, not a
// second mechanism.

/** The four as-built words. A stage is one of these and nothing else. */
const STAGE_STATUSES = ["done", "partial", "planned", "accepted-residual"] as const;
type StageStatus = (typeof STAGE_STATUSES)[number];

/** The six delivery stages of the section 11 table, in its order. */
const STAGE_IDS = ["A", "B", "C", "D", "E", "F"] as const;
type StageId = (typeof STAGE_IDS)[number];

/** One stage row: the note's criterion and its as-built answer. */
interface StageEntry {
  readonly id: StageId;
  /** The section 11 table's independently verifiable criterion, one line. */
  readonly criteria: string;
  readonly status: StageStatus;
  /** Guard stems under test/js/guard that own this stage. */
  readonly ownerGuards: readonly string[];
  /** The command a reviewer runs to re-check the status. */
  readonly evidenceCommand: string;
  /** Why a non-done stage is not done. Required unless status is done. */
  readonly gapReason?: string;
  /** The design-note anchor an accepted residual points at (section N.N). */
  readonly designRef?: string;
}

/** Tools an evidence command may start with: a reviewer can run each one. */
const EVIDENCE_TOOLS = [
  "git grep",
  "gh",
  "node node_modules/vitest",
  "npm run",
] as const;

/** The six rows, as-built at the head this file landed on. */
const STAGE_REGISTRY: readonly StageEntry[] = [
  {
    id: "A",
    criteria: "one LayerDoc aggregate and one persistence path",
    status: "done",
    ownerGuards: ["storage-key-vocabulary", "layerdoc-single-record"],
    evidenceCommand:
      "git grep -n layer_doc origin/main -- foliplus/js/core/layer/model/layerDoc.ts",
  },
  {
    id: "B",
    criteria: "one resolve point and a frozen View",
    status: "partial",
    ownerGuards: ["resolve-once"],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/resolve-once.test.ts",
    gapReason:
      "the single resolve point is done; the freeze depth is an accepted residual (design section 3.3)",
  },
  {
    id: "C",
    criteria: "the apply five-step pipeline and command-ised presence",
    status: "partial",
    ownerGuards: ["order-write-funnel", "assignment-schema", "command-type-vocabulary"],
    evidenceCommand:
      "git grep -n applyCommand origin/main -- foliplus/js/control/LayerControl/controller.ts",
    gapReason:
      "intent, style, fold and rename still have local writes in the panel (gap document sections 1 and 3)",
  },
  {
    id: "D",
    criteria: "the dimension registry is the one table",
    status: "partial",
    ownerGuards: ["dimension-registry"],
    evidenceCommand:
      "node node_modules/vitest/vitest.mjs run test/js/guard/dimension-registry.test.ts",
    gapReason:
      "5 of 11 read seams are migrated, and DimensionDescriptor has zero production hits",
  },
  {
    id: "E",
    criteria: "the kind registry and the group read path",
    status: "planned",
    ownerGuards: ["order-vocabulary"],
    evidenceCommand:
      "git grep -n ORDER_KIND_DESCRIPTOR origin/main -- foliplus/js/core/layer/model/kind.ts",
    gapReason:
      "the group version was deferred to the next version by the user decision, and the group read path has no guard mapping",
  },
  {
    id: "F",
    criteria: "the legacy order representations are deleted",
    status: "partial",
    ownerGuards: ["order-source"],
    evidenceCommand:
      "git grep -nE LayerOrder|folderLayout|arrangement|rerankRoots|groupByFolder origin/main -- foliplus/js",
    gapReason:
      "LayerRuntimeStore is still on disk even though the section 11-F assertion says deleted; the snapshot noun is ambiguous",
  },
];

/**
 * Every problem in one stage table: row set, closed status, owner guards on
 * disk, explanations for non-done rows, residual design anchors, entry
 * hygiene and cross-row ownership. Empty means the table answers its section.
 *
 * Pure over its inputs so a broken copy can be injected: guardExists is the
 * meta-guard's disk set, defaulting to "every stem exists" for a data-only use.
 */
const validateStageRegistry = (
  rows: readonly StageEntry[] = STAGE_REGISTRY,
  guardExists: (stem: string) => boolean = () => true,
): string[] => {
  const problems: string[] = [];
  const seenIds = new Map<string, number>();
  for (const row of rows) {
    seenIds.set(row.id, (seenIds.get(row.id) ?? 0) + 1);
    if (!(STAGE_IDS as readonly string[]).includes(row.id)) {
      problems.push(`${row.id}: unknown stage id`);
    }
    if (!(STAGE_STATUSES as readonly string[]).includes(row.status)) {
      problems.push(`${row.id}: unknown status ${row.status}`);
    }
    if (row.criteria.trim().length === 0) problems.push(`${row.id}: empty criteria`);
    if (!EVIDENCE_TOOLS.some(tool => row.evidenceCommand.startsWith(tool))) {
      problems.push(
        `${row.id}: evidence command must start with a known tool (${EVIDENCE_TOOLS.join(", ")})`,
      );
    }
    if (row.status === "done" && row.ownerGuards.length === 0) {
      problems.push(`${row.id}: done without an owner guard`);
    }
    if (row.status !== "done" && (row.gapReason ?? "").trim().length < 20) {
      problems.push(`${row.id}: ${row.status} needs a gap reason of 20+ chars`);
    }
    if (
      row.status === "accepted-residual" &&
      !/^§\d+(\.\d+)*$/.test(row.designRef ?? "")
    ) {
      problems.push(`${row.id}: accepted residual needs a design ref (section N.N)`);
    }
    if (new Set(row.ownerGuards).size !== row.ownerGuards.length) {
      problems.push(`${row.id}: duplicate owner guard`);
    }
    for (const stem of row.ownerGuards) {
      if (!guardExists(stem)) {
        problems.push(`${row.id}: owner guard ${stem} is not on disk`);
      }
    }
  }
  for (const id of STAGE_IDS) {
    const count = seenIds.get(id) ?? 0;
    if (count !== 1) problems.push(`${id}: expected exactly one row, found ${count}`);
  }
  for (const id of seenIds.keys()) {
    if (!(STAGE_IDS as readonly string[]).includes(id)) {
      problems.push(`${id}: unknown stage row`);
    }
  }
  // One guard owning two stages would hide which stage is really watched.
  const claimedBy = new Map<string, string[]>();
  for (const row of rows) {
    for (const stem of row.ownerGuards) {
      claimedBy.set(stem, [...(claimedBy.get(stem) ?? []), row.id]);
    }
  }
  for (const [stem, ids] of claimedBy) {
    if (ids.length > 1) problems.push(`${stem}: claimed by ${ids.join(", ")}`);
  }
  return problems;
};

export {
  EVIDENCE_TOOLS,
  STAGE_IDS,
  STAGE_REGISTRY,
  STAGE_STATUSES,
  validateStageRegistry,
};
export type { StageEntry, StageId, StageStatus };
