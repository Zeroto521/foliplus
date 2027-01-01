// test/js/guard/kit/testStrategyRegistry - the test-strategy obligations.
//
// The design note lists six test obligations as prose with a status sentence.
// Nothing tied that prose to real tests, so a strategy could go missing without
// a red. One row per obligation: the requirement, the owner test files, the
// status and - for anything not covered - the gap reason. The
// invariant-registry meta-guard validates it against the files on disk; this
// module owns no scan of its own.

/** The closed id list: a row added or dropped without this list is a problem. */
const TEST_STRATEGY_IDS = [
  "view-golden",
  "command-properties",
  "effects-order",
  "invariant-guards",
  "parity",
  "extensions-isolation",
] as const;

type TestStrategyId = (typeof TEST_STRATEGY_IDS)[number];
type TestStrategyStatus = "covered" | "partial" | "missing";

type TestStrategyEntry = {
  readonly id: TestStrategyId;
  /** The requirement, one line. The design note's test-strategy item is the
   *  prose source; this table is its machine copy. */
  readonly requirement: string;
  /** Owner test files, relative to test/js. */
  readonly ownerTests: readonly string[];
  readonly status: TestStrategyStatus;
  /** Why a non-covered row is not covered; required then, at least 20 chars. */
  readonly gapReason?: string;
};

const TEST_STRATEGY_REGISTRY: readonly TestStrategyEntry[] = [
  {
    id: "view-golden",
    requirement: "golden snapshots of View",
    ownerTests: ["core/layer/resolve/view.test.ts"],
    status: "covered",
  },
  {
    id: "command-properties",
    requirement:
      "property tests for Command (idempotent, no-op returns the same reference)",
    ownerTests: [
      "core/layer/command/apply.properties.test.ts",
      "core/layer/command/dispatch.rejections.test.ts",
    ],
    status: "covered",
  },
  {
    id: "effects-order",
    requirement: "Effects order tests",
    ownerTests: ["core/layer/command/apply.test.ts"],
    status: "covered",
  },
  {
    id: "invariant-guards",
    requirement: "invariant guards",
    ownerTests: ["guard/invariant-registry.test.ts"],
    status: "covered",
  },
  {
    id: "parity",
    requirement: "parity tests against the old behaviour",
    ownerTests: [
      "control/LayerControl/controller.parity.test.ts",
      "guard/config-default-parity.test.ts",
    ],
    status: "partial",
    gapReason:
      "only point-wise parity tests exist; no whole-projection comparison against the old behaviour",
  },
  {
    id: "extensions-isolation",
    requirement: "extensions isolation tests",
    ownerTests: [],
    status: "missing",
    gapReason:
      "the extensions namespace is deferred; no contract or code exists to isolate yet",
  },
];

const STRATEGY_STATUSES: readonly TestStrategyStatus[] = [
  "covered",
  "partial",
  "missing",
];
const MIN_GAP_REASON = 20;

/** Every row is closed, named and honest: the id set is exact, an owner test
 *  must exist on disk, a covered row owns a test and a gap row says why. */
const validateTestStrategyRegistry = (
  entries: readonly TestStrategyEntry[],
  testExists: (path: string) => boolean,
): string[] => {
  const problems: string[] = [];
  if (entries.length === 0) {
    problems.push("the test-strategy registry is empty");
    return problems;
  }
  const ids = entries.map(entry => entry.id);
  for (const id of TEST_STRATEGY_IDS) {
    if (!ids.includes(id)) problems.push(`${id}: missing row`);
  }
  for (const id of ids) {
    if (!(TEST_STRATEGY_IDS as readonly string[]).includes(id)) {
      problems.push(`${id}: unknown strategy id`);
    }
  }
  if (new Set(ids).size !== ids.length) {
    problems.push("a strategy id is declared twice");
  }
  for (const entry of entries) {
    if (!entry.requirement.trim()) problems.push(`${entry.id}: no requirement`);
    if (!STRATEGY_STATUSES.includes(entry.status)) {
      problems.push(`${entry.id}: unknown status ${entry.status}`);
    }
    for (const path of entry.ownerTests) {
      if (!path.endsWith(".test.ts")) {
        problems.push(`${entry.id}: owner ${path} is not a test file`);
      } else if (!testExists(path)) {
        problems.push(`${entry.id}: owner test ${path} does not exist`);
      }
    }
    if (entry.status === "covered" && entry.ownerTests.length === 0) {
      problems.push(`${entry.id}: covered without an owner test`);
    }
    if (
      entry.status !== "covered" &&
      (entry.gapReason ?? "").trim().length < MIN_GAP_REASON
    ) {
      problems.push(`${entry.id}: ${entry.status} needs a gap reason`);
    }
  }
  return problems;
};

export {
  MIN_GAP_REASON,
  STRATEGY_STATUSES,
  TEST_STRATEGY_IDS,
  TEST_STRATEGY_REGISTRY,
  validateTestStrategyRegistry,
};
export type { TestStrategyEntry, TestStrategyId, TestStrategyStatus };
