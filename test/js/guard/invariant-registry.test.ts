// test/js/guard/invariant-registry — the section 8 invariant table has a live owner for every row.
//
// A guard tree can grow while an invariant quietly loses its owner: nothing
// compares the design note's rows with the files on disk. This meta-guard
// validates shared/invariantRegistry.ts against the guard directory, requires
// every declared probe to report, and derives the missing #5 priority-chain
// scan from the same table (no second guard file).
//
// Batch-K mutation map (R ids from the batch note; the review that proposed
// them is not in the repo, so the mapping lives here):
//   R1 delete one owner-guard row      -> "rejects a guarded row with no owner guard"
//                                        + "rejects an owner guard that is not on disk"
//   R2 a probe reports nothing        -> "declares only probes that are registered and report"
//   R3 duplicate probe registration   -> shared/guardHygiene.test.ts "rejects a duplicate probe name"
//   R4 mutate the returned probe list -> shared/guardHygiene.test.ts "hands out a frozen copy"
//   R5 priority chain rebuilt outside -> "#5 priority chain scan > reports an injected chain"
//   R6 delete a guard's RED self-test  -> NOT covered; no assertion owns this yet.
import { CACHE_EXEMPTIONS } from "./shared/cacheExemptions.js";
import { assertProbesReport, registeredGuardProbes } from "./shared/guardHygiene.js";
import "./shared/guardProbes.js";
import {
  CACHE_REGISTRY,
  CURRENT_MILESTONE,
  INVARIANTS,
  type InvariantEntry,
  MILESTONES,
  cacheContainers,
  cacheProblems,
  priorityChainViolations,
  probeProblems,
  validateInvariantRegistry,
} from "./shared/invariantRegistry.js";
import {
  STAGE_IDS,
  STAGE_REGISTRY,
  STAGE_STATUSES,
  type StageEntry,
  validateStageRegistry,
} from "./shared/stageRegistry.js";
import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const GUARD_DIR = resolve(ROOT, "test/js/guard");
const JS_DIR = resolve(ROOT, "foliplus/js");

const guardStems = new Set(
  readdirSync(GUARD_DIR)
    .filter(name => name.endsWith(".test.ts"))
    .map(name => name.replace(/\.test\.ts$/, "")),
);

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });

const rel = (path: string): string => relative(ROOT, path).replace(/\\/g, "/");

describe("section 8 invariant registry", () => {
  it("covers every invariant once, and every owner guard exists", () => {
    expect(validateInvariantRegistry(INVARIANTS, stem => guardStems.has(stem))).toEqual(
      [],
    );
  });

  it("declares only probes that are registered and report", () => {
    const names = registeredGuardProbes().map(probe => probe.name);
    expect(probeProblems(INVARIANTS, names)).toEqual([]);
    assertProbesReport(registeredGuardProbes());
  });

  // Negative controls: the validator must reject a broken copy, otherwise the
  // green above only proves it accepted the input it was given.
  it("rejects a guarded row with no owner guard (negative fixture)", () => {
    const [first] = INVARIANTS;
    const broken = [{ ...first, guards: [] }, ...INVARIANTS.slice(1)];
    expect(validateInvariantRegistry(broken, stem => guardStems.has(stem))).toContain(
      `#${first.id}: guarded without an owner guard`,
    );
  });

  it("rejects an owner guard that is not on disk (negative fixture)", () => {
    const [first] = INVARIANTS;
    const broken = [{ ...first, guards: ["never-a-guard"] }, ...INVARIANTS.slice(1)];
    expect(validateInvariantRegistry(broken, stem => guardStems.has(stem))).toContain(
      `#${first.id}: missing guard never-a-guard`,
    );
  });

  it("rejects a phantom probe (negative fixture)", () => {
    const [first] = INVARIANTS;
    const broken = [{ ...first, probe: "phantom:probe" }];
    expect(
      probeProblems(broken, ["author-name-single-write:second-write"]),
    ).not.toEqual([]);
  });

  it("rejects a registered probe that no row references (negative fixture)", () => {
    expect(probeProblems(INVARIANTS, ["ghost:probe"], {})).toContain(
      "probe ghost:probe is registered but no invariant row references it",
    );
  });

  it("rejects a shared probe entry that is stale (negative fixture)", () => {
    expect(probeProblems(INVARIANTS, [], { "gone:probe": "old reason" })).toContain(
      "shared probe gone:probe is stale: not registered",
    );
  });

  it("rejects a shared probe without a reason (negative fixture)", () => {
    expect(
      probeProblems(INVARIANTS, ["shared:probe"], { "shared:probe": "  " }),
    ).toContain("shared probe shared:probe needs a reason");
  });

  it("rejects a shared probe that a row now references (negative fixture)", () => {
    const probed = INVARIANTS.find(entry => entry.probe !== undefined);
    if (!probed?.probe) throw new Error("no probed invariant to corrupt");
    expect(
      probeProblems(INVARIANTS, [probed.probe], { [probed.probe]: "shared" }),
    ).toContain(
      `shared probe ${probed.probe} is referenced by a row; remove the shared entry`,
    );
  });

  it("rejects a guarded row with neither a probe nor a waiver (negative fixture)", () => {
    const [first] = INVARIANTS;
    const broken = [{ ...first, probe: undefined, probeWaived: undefined }];
    expect(validateInvariantRegistry(broken, stem => guardStems.has(stem))).toContain(
      `#${first.id}: guarded without a probe or a probe waiver`,
    );
  });

  it("rejects a probe and a waiver on the same row (negative fixture)", () => {
    const withProbe = INVARIANTS.find(entry => entry.probe !== undefined);
    if (!withProbe) throw new Error("no probed invariant to corrupt");
    const broken = [{ ...withProbe, probeWaived: "both" }];
    expect(validateInvariantRegistry(broken, stem => guardStems.has(stem))).toContain(
      `#${withProbe.id}: probe and probeWaived are mutually exclusive`,
    );
  });

  it("rejects an empty probe waiver (negative fixture)", () => {
    const [first] = INVARIANTS;
    const broken = [{ ...first, probeWaived: "  " }];
    expect(validateInvariantRegistry(broken, stem => guardStems.has(stem))).toContain(
      `#${first.id}: probeWaived needs a reason`,
    );
  });

  /** Replace one row while keeping the full 13-row table, so a review-field
   *  fixture fails only on the rule under test. */
  const withRow = (id: number, patch: Partial<InvariantEntry>): InvariantEntry[] =>
    INVARIANTS.map(entry => (entry.id === id ? { ...entry, ...patch } : entry));

  it("rejects a waiver without a review milestone (negative fixture)", () => {
    const waived = INVARIANTS.find(entry => entry.probeWaived !== undefined);
    if (!waived) throw new Error("no waived invariant to corrupt");
    expect(
      validateInvariantRegistry(withRow(waived.id, { reviewUntil: undefined }), stem =>
        guardStems.has(stem),
      ),
    ).toContain(`#${waived.id}: waiver without a review milestone`);
  });

  it("rejects a review milestone that has arrived (negative fixture)", () => {
    const waived = INVARIANTS.find(entry => entry.probeWaived !== undefined);
    if (!waived) throw new Error("no waived invariant to corrupt");
    expect(
      validateInvariantRegistry(
        withRow(waived.id, { reviewUntil: CURRENT_MILESTONE }),
        stem => guardStems.has(stem),
      ),
    ).toContain(
      `#${waived.id}: review milestone ${CURRENT_MILESTONE} is due (current ${CURRENT_MILESTONE}); re-review the waiver`,
    );
  });

  it("rejects a waiver older than the current milestone (negative fixture)", () => {
    const waived = INVARIANTS.find(entry => entry.probeWaived !== undefined);
    if (!waived) throw new Error("no waived invariant to corrupt");
    const latest = MILESTONES[MILESTONES.length - 1];
    expect(
      validateInvariantRegistry(
        withRow(waived.id, { reviewUntil: MILESTONES[0] }),
        stem => guardStems.has(stem),
        latest,
      ),
    ).toContain(
      `#${waived.id}: review milestone ${MILESTONES[0]} is due (current ${latest}); re-review the waiver`,
    );
  });

  it("rejects an unknown review milestone (negative fixture)", () => {
    const waived = INVARIANTS.find(entry => entry.probeWaived !== undefined);
    if (!waived) throw new Error("no waived invariant to corrupt");
    expect(
      validateInvariantRegistry(withRow(waived.id, { reviewUntil: "v9.9" }), stem =>
        guardStems.has(stem),
      ),
    ).toContain(`#${waived.id}: unknown review milestone v9.9`);
  });

  it("rejects an internal card id as a review card (negative fixture)", () => {
    const waived = INVARIANTS.find(entry => entry.probeWaived !== undefined);
    if (!waived) throw new Error("no waived invariant to corrupt");
    expect(
      validateInvariantRegistry(
        withRow(waived.id, { reviewCard: "internal-card" }),
        stem => guardStems.has(stem),
      ),
    ).toContain(`#${waived.id}: review card must be a real GitHub id`);
  });
});

describe("#5 priority chain scan", () => {
  it("scans the real JS tree non-vacuously and reports nothing", () => {
    const files = walk(JS_DIR);
    expect(files.length).toBeGreaterThan(100);
    const violations = files.flatMap(file =>
      priorityChainViolations(readFileSync(file, "utf8"), rel(file)),
    );
    expect(violations).toEqual([]);
  });

  it("reports an injected chain outside the dimension seam (negative fixture)", () => {
    expect(
      priorityChainViolations(
        "const merged = intent ?? layerInfo.declared;",
        "foliplus/js/control/Injected.ts",
      ),
    ).not.toEqual([]);
  });

  it("reports a layerInfo fallback even with one priority word", () => {
    expect(
      priorityChainViolations(
        "const v = something ?? layerInfo.intent;",
        "foliplus/js/control/Injected.ts",
      ),
    ).not.toEqual([]);
  });

  it("keeps the dimension seams and single-word reads green (positive controls)", () => {
    expect(
      priorityChainViolations(
        "const value = intent ?? declared ?? defaults;",
        "foliplus/js/core/layer/resolve/dimension/label.ts",
      ),
    ).toEqual([]);
    expect(
      priorityChainViolations(
        "const v = intent ?? [];",
        "foliplus/js/control/LayerControl/domain/dimensionVocabulary.ts",
      ),
    ).toEqual([]);
    expect(
      priorityChainViolations(
        "const specs = layerInfo.paneSpecs ?? [];",
        "foliplus/js/core/layer/runtime/pane.ts",
      ),
    ).toEqual([]);
    expect(
      priorityChainViolations(
        "return input.declared() ?? input.authorDefault ?? 1;",
        "foliplus/js/core/layer/paintObservation.ts",
      ),
    ).toEqual([]);
  });

  it("reports a two-word chain that never mentions intent (R1)", () => {
    expect(
      priorityChainViolations(
        "const injected = declared ?? authorDefault;",
        "foliplus/js/control/LayerControl/domain/count.ts",
      ),
    ).not.toEqual([]);
  });

  it("caps the owner chain: a second chain in the owner file is reported (R2)", () => {
    const source = [
      "return input.declared() ?? input.authorDefault ?? 1;",
      "const injected = declared ?? authorDefault;",
    ].join("\n");
    const violations = priorityChainViolations(
      source,
      "foliplus/js/core/layer/paintObservation.ts",
    );
    expect(violations.some(v => v.includes("rebuilt outside"))).toBe(true);
    expect(violations.some(v => v.includes("allowlist stale"))).toBe(false);
  });

  it("fails when the owner chain disappears (stale, R3)", () => {
    expect(
      priorityChainViolations(
        "const x = 1;",
        "foliplus/js/core/layer/paintObservation.ts",
      ),
    ).toContainEqual(expect.stringContaining("allowlist stale: expected 1, found 0"));
  });

  it("joins continuation lines before matching (R4)", () => {
    expect(
      priorityChainViolations(
        "const injected = intent\n  ?? declared;",
        "foliplus/js/control/LayerControl/domain/count.ts",
      ),
    ).not.toEqual([]);
  });

  it("keeps a joined dimension seam green (R6)", () => {
    expect(
      priorityChainViolations(
        "const value = intent\n  ?? declared\n  ?? defaults;",
        "foliplus/js/core/layer/resolve/dimension/label.ts",
      ),
    ).toEqual([]);
  });

  it("ignores priority words in comments", () => {
    expect(
      priorityChainViolations(
        "// declared ?? authorDefault is the owner adapter chain",
        "foliplus/js/control/LayerControl/domain/count.ts",
      ),
    ).toEqual([]);
  });
});

describe("cache registry completeness", () => {
  /** Every production source, so the scanner filters the layer scope itself. */
  const sources = (): Record<string, string> =>
    Object.fromEntries(
      walk(JS_DIR).map(file => [rel(file), readFileSync(file, "utf8")]),
    );

  it("scans the layer-scope tree, not an empty walk", () => {
    expect(cacheContainers(sources()).length).toBeGreaterThan(10);
  }, 60_000);

  it("registers or exempts every mutable container", () => {
    expect(cacheProblems(cacheContainers(sources()))).toEqual([]);
  }, 60_000);

  it("turns RED on an unregistered container", () => {
    expect(
      cacheProblems([
        { cache: "foliplus/js/core/layer/ghost.ts|mystery", kind: "module" },
      ]),
    ).toContainEqual(expect.stringContaining("neither registered nor exempt"));
  });

  it("turns RED on a stale exemption", () => {
    expect(
      cacheProblems(
        [],
        [],
        [
          {
            cache: "foliplus/js/core/layer/gone.ts|oldCache",
            reason: "removed with its module",
          },
        ],
      ),
    ).toContainEqual(expect.stringContaining("stale exemption"));
  });

  it("turns RED on a stale registry row", () => {
    expect(
      cacheProblems(
        [],
        [
          {
            cache: "foliplus/js/core/layer/gone.ts|oldCache",
            owner: "gone",
            invalidate: "nothing",
          },
        ],
        [],
      ),
    ).toContainEqual(expect.stringContaining("stale registry entry"));
  });

  it("keeps the registry and the exemption list disjoint", () => {
    for (const entry of CACHE_REGISTRY) {
      expect(CACHE_EXEMPTIONS.some(exempt => exempt.cache === entry.cache)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Section 11: the stage table is design-note state, so it gets the same
// treatment as the section 8 invariants: machine-readable rows validated
// against the guard tree on disk, with one injected negative per rule.
// ---------------------------------------------------------------------------
describe("section 11 stage registry", () => {
  const guardExists = (stem: string): boolean => guardStems.has(stem);

  it("validates the real table against the guard tree on disk", () => {
    expect(validateStageRegistry(STAGE_REGISTRY, guardExists)).toEqual([]);
  });

  it("keeps exactly one row per stage, in A-F order", () => {
    expect(STAGE_REGISTRY.map(entry => entry.id)).toEqual([...STAGE_IDS]);
  });

  it("keeps the status vocabulary closed", () => {
    expect([...STAGE_STATUSES]).toEqual([
      "done",
      "partial",
      "planned",
      "accepted-residual",
    ]);
  });

  it.each([
    [
      "a missing row",
      STAGE_REGISTRY.filter(entry => entry.id !== "F"),
      "F: expected exactly one row, found 0",
    ],
    [
      "a duplicate row",
      [...STAGE_REGISTRY, STAGE_REGISTRY[0]],
      "A: expected exactly one row, found 2",
    ],
    [
      "an unknown stage id",
      [...STAGE_REGISTRY, { ...STAGE_REGISTRY[0], id: "G" as never }],
      "G: unknown stage id",
    ],
    [
      "an unknown status",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A" ? { ...entry, status: "in-progress" as never } : entry,
      ),
      "A: unknown status in-progress",
    ],
    [
      "a done row with no owner guard",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A" ? { ...entry, ownerGuards: [] } : entry,
      ),
      "A: done without an owner guard",
    ],
    [
      "an owner guard that is not on disk",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A" ? { ...entry, ownerGuards: ["no-such-guard"] } : entry,
      ),
      "A: owner guard no-such-guard is not on disk",
    ],
    [
      "a partial row with no gap reason",
      STAGE_REGISTRY.map(entry =>
        entry.id === "B" ? { ...entry, gapReason: undefined } : entry,
      ),
      "B: partial needs a gap reason of 20+ chars",
    ],
    [
      "a residual row with no design ref",
      STAGE_REGISTRY.map(entry =>
        entry.id === "B"
          ? { ...entry, status: "accepted-residual" as never, designRef: undefined }
          : entry,
      ),
      "B: accepted residual needs a design ref",
    ],
    [
      "a duplicate owner guard",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A"
          ? { ...entry, ownerGuards: ["resolve-once", "resolve-once"] }
          : entry,
      ),
      "A: duplicate owner guard",
    ],
    [
      "an empty criteria",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A" ? { ...entry, criteria: " " } : entry,
      ),
      "A: empty criteria",
    ],
    [
      "an evidence command with an unknown tool",
      STAGE_REGISTRY.map(entry =>
        entry.id === "A" ? { ...entry, evidenceCommand: "curl x" } : entry,
      ),
      "A: evidence command must start with a known tool",
    ],
  ])("rejects %s", (_label, rows, expected) => {
    expect(
      validateStageRegistry(rows as readonly StageEntry[], guardExists),
    ).toContainEqual(expect.stringContaining(expected as string));
  });
});
