// test/js/guard/invariant-registry — the section 8 invariant table has a live owner for every row.
//
// A guard tree can grow while an invariant quietly loses its owner: nothing
// compares the design note's rows with the files on disk. This meta-guard
// validates kit/invariantRegistry.ts against the guard directory, requires
// every declared probe to report, and derives the missing #5 priority-chain
// scan from the same table (no second guard file).
//
// Batch-K mutation map (R ids from the batch note; the review that proposed
// them is not in the repo, so the mapping lives here):
//   R1 delete one owner-guard row      -> "rejects a guarded row with no owner guard"
//                                        + "rejects an owner guard that is not on disk"
//   R2 a probe reports nothing        -> "declares only probes that are registered and report"
//   R3 duplicate probe registration   -> kit/guardHygiene.test.ts "rejects a duplicate probe name"
//   R4 mutate the returned probe list -> kit/guardHygiene.test.ts "hands out a frozen copy"
//   R5 priority chain rebuilt outside -> "#5 priority chain scan > reports an injected chain"
//   R6 delete a guard's RED self-test  -> "carries a RED marker for every guarded row"
//                                        (kit/redMarkers.ts, with its own negative cases)
import { asInvalidInput } from "../fixture.js";
import { sourceFile } from "./kit/ast.js";
import { CACHE_EXEMPTIONS } from "./kit/cacheExemptions.js";
import { DERIVED_CACHES } from "./kit/derivedCaches.js";
import {
  GLOSSARY,
  type GlossaryEntry,
  type GlossaryFamily,
  glossaryProblems,
} from "./kit/glossaryRegistry.js";
import { assertProbesReport, registeredGuardProbes } from "./kit/guardHygiene.js";
import "./kit/guardProbes.js";
import { GUARD_TREE_SUBJECTS } from "./kit/guardTreeSubjects.js";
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
  validateStageInvariantRefs,
} from "./kit/invariantRegistry.js";
import { STORAGE_DECLARATIONS } from "./kit/multiWriteDeclarations.js";
import { redMarkerProblems, redMarkersOf } from "./kit/redMarkers.js";
import {
  STAGE_REGISTRY,
  type StageEntry,
  UNSTAGED_INVARIANTS,
  validateStageRegistry,
} from "./kit/stageRegistry.js";
import {
  AUDITED_OVERLAPS,
  type TableKeys,
  tableConsistencyProblems,
} from "./kit/tableConsistency.js";
import {
  TEST_STRATEGY_IDS,
  TEST_STRATEGY_REGISTRY,
  validateTestStrategyRegistry,
} from "./kit/testStrategyRegistry.js";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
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
    // invariant-red: test:covers every invariant once, and every owner guard exists
    expect(validateInvariantRegistry(INVARIANTS, stem => guardStems.has(stem))).toEqual(
      [],
    );
  });

  it("declares only probes that are registered and report", () => {
    const names = registeredGuardProbes().map(probe => probe.name);
    expect(probeProblems(INVARIANTS, names)).toEqual([]);
    assertProbesReport(registeredGuardProbes());
  });

  it("carries a RED marker for every guarded row", () => {
    const files = [...guardStems].map(stem => ({
      stem,
      source: readFileSync(resolve(GUARD_DIR, `${stem}.test.ts`), "utf8"),
    }));
    const registered = registeredGuardProbes().map(probe => probe.name);
    expect(redMarkerProblems(INVARIANTS, files, registered)).toEqual([]);
    // Anti-vacuous: every guarded row must really be covered by a marker.
    const markers = files.flatMap(file => redMarkersOf(file.stem, file.source));
    const guarded = INVARIANTS.filter(entry => entry.status === "guarded");
    const covered = guarded.filter(entry =>
      markers.some(marker => entry.guards.includes(marker.stem)),
    );
    expect(covered).toHaveLength(guarded.length);
  });

  it("rejects a guarded row without a RED marker (negative fixture)", () => {
    expect(redMarkerProblems(INVARIANTS, [], [])).toContain(
      `#${INVARIANTS[0].id}: guarded without a RED marker`,
    );
  });

  it("rejects a marker outside an it() body (negative fixture)", () => {
    const [first] = INVARIANTS;
    const stem = first.guards[0];
    const source = `// invariant-red: test:any\n${readFileSync(
      resolve(GUARD_DIR, `${stem}.test.ts`),
      "utf8",
    )}`;
    expect(redMarkerProblems([first], [{ stem, source }], [])).toContain(
      `test/js/guard/${stem}.test.ts:1: invariant-red marker outside an it() body`,
    );
  });

  it("rejects an unregistered probe owner and a ghost test owner (negative fixture)", () => {
    const [first] = INVARIANTS;
    const stem = first.guards[0];
    const source =
      'it("real", () => {\n  // invariant-red: ghost:probe\n  // invariant-red: test:ghost title\n});\n';
    const problems = redMarkerProblems([first], [{ stem, source }], []);
    expect(problems).toContain(
      `test/js/guard/${stem}.test.ts:2: invariant-red owner ghost:probe is not a registered probe`,
    );
    expect(problems).toContain(
      `test/js/guard/${stem}.test.ts:3: invariant-red test "ghost title" does not exist`,
    );
  });

  it("rejects an orphan marker in a non-owner guard (negative fixture)", () => {
    const [first] = INVARIANTS;
    const source = 'it("x", () => {\n  // invariant-red: test:x\n});\n';
    expect(
      redMarkerProblems([first], [{ stem: "not-an-owner", source }], []),
    ).toContain(
      "test/js/guard/not-an-owner.test.ts:2: invariant-red marker in a non-owner guard",
    );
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

  it("rejects a current milestone that is not a MILESTONES entry (negative fixture)", () => {
    // An unknown current label makes `now = -1`, which silently skips every
    // expiry check; it must be a member of the ordered list.
    expect(
      validateInvariantRegistry(INVARIANTS, stem => guardStems.has(stem), "v9.9"),
    ).toContain("CURRENT_MILESTONE v9.9 is not a MILESTONES entry");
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

  // One case per shape rule: a failure names the rule instead of the fifth
  // assertion inside one bundled test.
  const rowShapeCases: ReadonlyArray<
    readonly [name: string, rows: InvariantEntry[], expected: string]
  > = [
    [
      "a row id outside the table",
      [...INVARIANTS, { ...INVARIANTS[0], id: 14 }],
      "#14: not a section 8 invariant",
    ],
    [
      "empty invariant text",
      withRow(1, { invariant: "  " }),
      "#1: empty invariant text",
    ],
    [
      "a guard listed twice",
      withRow(1, { guards: ["order-source", "order-source"] }),
      "#1: duplicate guard in its own list",
    ],
    [
      "a missing row",
      INVARIANTS.filter(entry => entry.id !== 13),
      "#13: expected exactly one row, found 0",
    ],
    [
      "a test-only row without a reason",
      withRow(7, { reason: undefined }),
      "#7: test-only without a reason",
    ],
  ];
  for (const [name, rows, expected] of rowShapeCases) {
    it(`rejects row shape drift: ${name} (negative fixture)`, () => {
      expect(validateInvariantRegistry(rows, stem => guardStems.has(stem))).toContain(
        expected,
      );
    });
  }

  it("rejects probe fields on a non-guarded row (negative fixtures)", () => {
    const testOnly = INVARIANTS.find(entry => entry.status === "test-only");
    if (!testOnly) throw new Error("no test-only invariant to corrupt");
    const check = (rows: InvariantEntry[]): string[] =>
      validateInvariantRegistry(rows, stem => guardStems.has(stem));
    expect(check([{ ...testOnly, probe: "some:probe" }])).toContain(
      `#${testOnly.id}: probe on a non-guarded row`,
    );
    expect(check([{ ...testOnly, probeWaived: "why" }])).toContain(
      `#${testOnly.id}: probeWaived on a non-guarded row`,
    );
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
        "foliplus/js/core/layer/paint/observation.ts",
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
      "foliplus/js/core/layer/paint/observation.ts",
    );
    expect(violations.some(v => v.includes("rebuilt outside"))).toBe(true);
    expect(violations.some(v => v.includes("allowlist stale"))).toBe(false);
  });

  it("fails when the owner chain disappears (stale, R3)", () => {
    expect(
      priorityChainViolations(
        "const x = 1;",
        "foliplus/js/core/layer/paint/observation.ts",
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

  it("turns RED on a registry row without an owner", () => {
    const [first] = CACHE_REGISTRY;
    const containers = [{ cache: first.cache, kind: "module" as const }];
    expect(cacheProblems(containers, [{ ...first, owner: " " }], [])).toContainEqual(
      expect.stringContaining("registry entry needs an owner"),
    );
  });

  it("turns RED on a registry row without an invalidation source", () => {
    const [first] = CACHE_REGISTRY;
    const containers = [{ cache: first.cache, kind: "module" as const }];
    expect(
      cacheProblems(containers, [{ ...first, invalidate: " " }], []),
    ).toContainEqual(
      expect.stringContaining("registry entry needs an invalidation source"),
    );
  });

  it("turns RED on a duplicate registry entry", () => {
    const [first] = CACHE_REGISTRY;
    const containers = [{ cache: first.cache, kind: "module" as const }];
    expect(cacheProblems(containers, [first, first], [])).toContainEqual(
      expect.stringContaining("duplicate registry entry"),
    );
  });

  it("turns RED on a duplicate exemption", () => {
    const [first] = CACHE_EXEMPTIONS;
    const containers = [{ cache: first.cache, kind: "module" as const }];
    expect(cacheProblems(containers, [], [first, first])).toContainEqual(
      expect.stringContaining("duplicate exemption"),
    );
  });

  it("finds an instance container assigned in the constructor (injected fixture)", () => {
    const source = [
      "class Probe {",
      "  private cache: Map<string, number>;",
      "  constructor() { this.cache = new Map(); }",
      "}",
    ].join("\n");
    expect(
      cacheContainers({ "foliplus/js/core/layer/runtime/probe.ts": source }).map(
        container => container.cache,
      ),
    ).toEqual(["foliplus/js/core/layer/runtime/probe.ts|this.cache"]);
  });

  it("ignores a container outside the layer cache scope (injected fixture)", () => {
    expect(
      cacheContainers({ "foliplus/js/other.ts": "const cache = new Map();" }),
    ).toEqual([]);
  });

  it("keeps the literal-initialised lookup table out of the scan (documented boundary)", () => {
    expect(
      cacheContainers({
        "foliplus/js/core/layer/runtime/lookup.ts":
          'const table = new Map([["a", 1]]);',
      }),
    ).toEqual([]);
  });
});

describe("cross-table consistency", () => {
  // The four tables answer different questions about the same storage; this is
  // the one place that compares them. Exact `file|storage` keys, no counts: a
  // row may be added or retired without weakening the relation.
  const derivedKeys = DERIVED_CACHES.flatMap(decl =>
    decl.writes.map(write => `${write.file}|${write.storage}`),
  );
  const storageKeys = STORAGE_DECLARATIONS.map(
    declaration => `${declaration.file}|${declaration.storage}`,
  );
  const realTables = (): TableKeys => ({
    registry: CACHE_REGISTRY.map(entry => entry.cache),
    exemptions: CACHE_EXEMPTIONS.map(entry => entry.cache),
    derived: derivedKeys,
    storage: storageKeys,
  });

  it("classifies every overlap of the real declaration tables", () => {
    expect(tableConsistencyProblems(realTables())).toEqual([]);
    // A vacuous empty audit would pass the line above; the real audit is not empty.
    expect(AUDITED_OVERLAPS.length).toBeGreaterThan(0);
  });

  it("the four declaration tables are all non-empty", () => {
    const tables = realTables();
    expect(tables.registry.length).toBeGreaterThan(0);
    expect(tables.exemptions.length).toBeGreaterThan(0);
    expect(tables.derived.length).toBeGreaterThan(0);
    expect(tables.storage.length).toBeGreaterThan(0);
  });

  it("turns RED on an exemption that is also a derived cache", () => {
    // The historical defect: pane.discoveryCache was exempted as "not a derived
    // cache" while derivedCaches.ts declared it (fixed by hand in #2496).
    const tables = realTables();
    const key = derivedKeys.find(
      candidate =>
        !tables.exemptions.includes(candidate) && !tables.storage.includes(candidate),
    )!;
    expect(
      tableConsistencyProblems({
        ...tables,
        exemptions: [...tables.exemptions, key],
      }),
    ).toContainEqual(expect.stringContaining("exempted but declared a derived cache"));
  });

  it("turns RED on an overlap nobody classified", () => {
    const tables = realTables();
    expect(
      tableConsistencyProblems({
        ...tables,
        storage: [...tables.storage, tables.registry[0]],
      }),
    ).toContainEqual(expect.stringContaining("registry∩storage: unclassified overlap"));
  });

  it("turns RED when an audited overlap disappears", () => {
    const [gone] = AUDITED_OVERLAPS;
    const tables = realTables();
    const without = (keys: readonly string[]): string[] =>
      keys.filter(key => key !== gone.key);
    expect(
      tableConsistencyProblems({
        registry: without(tables.registry),
        exemptions: without(tables.exemptions),
        derived: without(tables.derived),
        storage: without(tables.storage),
      }),
    ).toContainEqual(expect.stringContaining(`stale audit entry ${gone.key}`));
  });

  it("turns RED on a duplicate derived write key", () => {
    const tables = realTables();
    expect(
      tableConsistencyProblems({
        ...tables,
        derived: [...tables.derived, tables.derived[0]],
      }),
    ).toContainEqual(expect.stringContaining("derived: duplicate write key"));
  });

  it("turns RED on an audited overlap without a reason", () => {
    const [first] = AUDITED_OVERLAPS;
    expect(
      tableConsistencyProblems(
        realTables(),
        AUDITED_OVERLAPS.map(entry =>
          entry === first ? { ...entry, reason: " " } : entry,
        ),
      ),
    ).toContainEqual(expect.stringContaining("audited overlap needs a reason"));
  });

  it("turns RED on a duplicate audit entry", () => {
    const [first] = AUDITED_OVERLAPS;
    expect(
      tableConsistencyProblems(realTables(), [...AUDITED_OVERLAPS, first]),
    ).toContainEqual(expect.stringContaining(`duplicate audit entry ${first.key}`));
  });

  it("enforces the declaration-table reason floor (39 rejected, 40 accepted)", () => {
    const [first] = AUDITED_OVERLAPS;
    const withReason = (reason: string) =>
      AUDITED_OVERLAPS.map(entry => (entry === first ? { ...entry, reason } : entry));
    expect(
      tableConsistencyProblems(realTables(), withReason("x".repeat(39))),
    ).toContainEqual(expect.stringContaining("audited overlap needs a reason"));
    expect(tableConsistencyProblems(realTables(), withReason("x".repeat(40)))).toEqual(
      [],
    );
  });
});

describe("stage table registry", () => {
  const guardExists = (stem: string): boolean => guardStems.has(stem);
  const guardRegistered = (stem: string): boolean => stem in GUARD_TREE_SUBJECTS;
  const withRow = (id: StageEntry["id"], patch: Partial<StageEntry>): StageEntry[] =>
    STAGE_REGISTRY.map(entry => (entry.id === id ? { ...entry, ...patch } : entry));

  it("covers every stage once, with live owner guards", () => {
    expect(validateStageRegistry(STAGE_REGISTRY, guardExists, guardRegistered)).toEqual(
      [],
    );
  });

  it("rejects a missing stage row (negative fixture)", () => {
    expect(
      validateStageRegistry(
        STAGE_REGISTRY.filter(entry => entry.id !== "F"),
        guardExists,
      ),
    ).toContain("F: expected exactly one row, found 0");
  });

  it("rejects an invented stage id (negative fixture)", () => {
    const rogue = [
      ...STAGE_REGISTRY,
      { ...STAGE_REGISTRY[0], id: "G" as StageEntry["id"] },
    ];
    expect(validateStageRegistry(rogue, guardExists)).toContain(
      "G: not a stage-table id",
    );
  });

  it("rejects a guard claimed by two stages (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("F", {
          ownerGuards: [...STAGE_REGISTRY[5].ownerGuards, "resolve-once"],
        }),
        guardExists,
      ),
    ).toContain("resolve-once: claimed by several stages B, F");
  });

  it("rejects an unknown status (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("A", { status: asInvalidInput<StageEntry["status"]>("finished") }),
        guardExists,
      ),
    ).toContain("A: unknown status finished");
  });

  it("rejects a done row without an owner guard (negative fixture)", () => {
    expect(
      validateStageRegistry(withRow("A", { ownerGuards: [] }), guardExists),
    ).toContain("A: done without an owner guard");
  });

  it("rejects an owner guard that is not on disk (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("A", { ownerGuards: ["never-a-guard"] }),
        guardExists,
      ),
    ).toContain("A: missing guard never-a-guard");
  });

  it("anchors each gap reason to the current mechanism", () => {
    // Prose pins: a reason that names a retired mechanism is a claim the table
    // cannot see on its own. Each pattern is the fact the stage now rests on.
    const reasons = new Map(
      STAGE_REGISTRY.map(entry => [entry.id, entry.gapReason ?? ""]),
    );
    expect(reasons.get("B")).toMatch(/frozen/);
    // C is done: a done row carries no gap reason.
    expect(reasons.get("C")).toBe("");
    expect(STAGE_REGISTRY.find(entry => entry.id === "C")?.status).toBe("done");
    expect(reasons.get("D")).toMatch(/read is required|module: null/);
    expect(reasons.get("E")).toMatch(/deferred/);
    // F is done: a done row carries no gap reason.
    expect(reasons.get("F")).toBe("");
    expect(STAGE_REGISTRY.find(entry => entry.id === "F")?.status).toBe("done");
  });

  it("rejects an owner guard that is on disk but not registered (injected RED)", () => {
    expect(
      validateStageRegistry(
        STAGE_REGISTRY,
        guardExists,
        stem => stem !== "resolve-once",
      ),
    ).toContain("B: guard resolve-once is not registered in the toolchain guard");
  });

  it("rejects a duplicate owner guard (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("C", { ownerGuards: ["order-write-funnel", "order-write-funnel"] }),
        guardExists,
      ),
    ).toContain("C: duplicate owner guard");
  });

  it("rejects a non-done row without a gap reason (negative fixture)", () => {
    expect(
      validateStageRegistry(withRow("B", { gapReason: undefined }), guardExists),
    ).toContain("B: partial without a gapReason");
  });

  it("rejects a gap reason shorter than 20 characters (negative fixture)", () => {
    expect(
      validateStageRegistry(withRow("B", { gapReason: "short" }), guardExists),
    ).toContain("B: gapReason shorter than 20 characters");
  });

  it("rejects an accepted residual without a design ref (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("F", { status: "accepted-residual", designRef: undefined }),
        guardExists,
      ),
    ).toContain("F: accepted-residual without a design:<n> designRef");
  });

  it("rejects a malformed design ref (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("F", { status: "accepted-residual", designRef: "not-an-anchor" }),
        guardExists,
      ),
    ).toContain("F: accepted-residual without a design:<n> designRef");
  });

  it("rejects an empty criterion (negative fixture)", () => {
    expect(
      validateStageRegistry(withRow("A", { criteria: "  " }), guardExists),
    ).toContain("A: empty criteria");
  });

  it("rejects a non-tool evidence command (negative fixture)", () => {
    expect(
      validateStageRegistry(
        withRow("A", { evidenceCommand: "curl example.com" }),
        guardExists,
      ),
    ).toContain("A: evidenceCommand must start with a known tool");
  });
});

describe("glossary table registry", () => {
  /** Resolve `<module>:<Symbol>` to an exported declaration in that module. */
  const exportsSymbol = (owner: string): boolean => {
    const [modulePath, symbol] = owner.split(":");
    if (!modulePath || !symbol) return false;
    const file = resolve(JS_DIR, modulePath);
    if (!existsSync(file)) return false;
    const source = sourceFile(file, readFileSync(file, "utf8"));
    const names = new Set<string>();
    const isExported = (node: ts.Node): boolean =>
      ts.canHaveModifiers(node) &&
      (ts.getModifiers(node) ?? []).some(
        modifier => modifier.kind === ts.SyntaxKind.ExportKeyword,
      );
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement) && isExported(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) {
            names.add(declaration.name.text);
          }
        }
      } else if (
        (ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name &&
        isExported(statement)
      ) {
        names.add(statement.name.text);
      } else if (
        ts.isExportDeclaration(statement) &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      ) {
        for (const element of statement.exportClause.elements) {
          names.add(element.name.text);
        }
      }
    }
    return names.has(symbol);
  };
  const guardRegistered = (stem: string): boolean =>
    guardStems.has(stem) && stem in GUARD_TREE_SUBJECTS;
  const defined = GLOSSARY.find(row => row.status === "defined")!;
  const withRow = (patch: Partial<GlossaryEntry>): GlossaryEntry[] =>
    GLOSSARY.map(row => (row === defined ? { ...row, ...patch } : row));
  const problems = (rows: GlossaryEntry[]): string[] =>
    glossaryProblems(rows, exportsSymbol, guardRegistered);

  it("classifies every term against a live owner and a live guard", () => {
    expect(glossaryProblems(GLOSSARY, exportsSymbol, guardRegistered)).toEqual([]);
    expect(GLOSSARY.length).toBeGreaterThanOrEqual(20);
  });

  it("turns RED on a duplicate term", () => {
    expect(problems([...GLOSSARY, GLOSSARY[0]])).toContain(
      `${GLOSSARY[0].term}: duplicate term`,
    );
  });

  it("turns RED on an unknown family", () => {
    expect(problems(withRow({ family: "nonsense" as GlossaryFamily }))).toContain(
      `${defined.term}: unknown family nonsense`,
    );
  });

  it("turns RED on a defined row without a guard", () => {
    expect(problems(withRow({ guard: undefined }))).toContain(
      `${defined.term}: defined without a guard`,
    );
  });

  it("turns RED on an owner that does not resolve", () => {
    expect(problems(withRow({ owner: "core/layer/nowhere.ts:NOPE" }))).toContain(
      `${defined.term}: owner core/layer/nowhere.ts:NOPE does not resolve`,
    );
  });

  it("turns RED on a guard that is not on disk", () => {
    expect(problems(withRow({ guard: "never-a-guard" }))).toContain(
      `${defined.term}: guard never-a-guard is not on disk`,
    );
  });

  it("turns RED on a missing row without a reason", () => {
    const missing = GLOSSARY.find(row => row.status === "missing")!;
    const short = GLOSSARY.map(row =>
      row === missing ? { ...row, reason: "short" } : row,
    );
    expect(problems(short)).toContain(`${missing.term}: missing needs a reason`);
  });

  it("turns RED on a stale owner", () => {
    expect(glossaryProblems(GLOSSARY, () => false, guardRegistered)).toContain(
      `${GLOSSARY[0].term}: owner ${GLOSSARY[0].owner} does not resolve`,
    );
  });

  it("turns RED when the table is nearly empty (anti-vacuous)", () => {
    expect(problems([GLOSSARY[0]])).toContain("table has 1 rows (< 20)");
  });

  it("turns RED on one owner defined in two families", () => {
    const first = GLOSSARY.find(row => row.family === "structure" && row.owner)!;
    const second = GLOSSARY.find(row => row.family === "command" && row.owner)!;
    const cross = GLOSSARY.map(row =>
      row === second ? { ...row, owner: first.owner } : row,
    );
    expect(problems(cross)).toContain(
      `${second.term}: owner ${first.owner} is defined in several families`,
    );
  });

  it("turns RED on a defined row without an owner and an unknown status", () => {
    expect(problems(withRow({ owner: undefined }))).toContain(
      `${defined.term}: defined without an owner`,
    );
    expect(
      problems(withRow({ status: asInvalidInput<GlossaryEntry["status"]>("done") })),
    ).toContain(`${defined.term}: unknown status done`);
  });

  it("turns RED on every anti-vacuous floor", () => {
    const one = [GLOSSARY.find(row => row.status === "defined")!];
    expect(problems(one)).toEqual(
      expect.arrayContaining([
        "table has 1 rows (< 20)",
        "table covers 1 families (< 7)",
        "table has 1 defined rows (< 10)",
        "table resolves 1 owners (< 15)",
      ]),
    );
  });
});

describe("test strategy registry", () => {
  const testExists = (path: string): boolean =>
    existsSync(resolve(process.cwd(), "test/js", path));

  it("covers every test-strategy obligation with a live owner test", () => {
    expect(validateTestStrategyRegistry(TEST_STRATEGY_REGISTRY, testExists)).toEqual(
      [],
    );
    // Anti-vacuous: the existence probe must really find the pinned files.
    const owned = TEST_STRATEGY_REGISTRY.flatMap(entry => entry.ownerTests);
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.filter(testExists)).toHaveLength(owned.length);
  });

  it("declares exactly the closed id set", () => {
    expect(TEST_STRATEGY_REGISTRY.map(entry => entry.id).sort()).toEqual(
      [...TEST_STRATEGY_IDS].sort(),
    );
  });

  it("rejects a missing row, a stale owner, a bare covered row and an unexplained gap", () => {
    const accept = () => true;
    const drop = TEST_STRATEGY_REGISTRY.filter(entry => entry.id !== "view-golden");
    expect(validateTestStrategyRegistry(drop, accept)).toContain(
      "view-golden: missing row",
    );
    const stale = TEST_STRATEGY_REGISTRY.map(entry =>
      entry.id === "effects-order" ? { ...entry, ownerTests: ["gone.test.ts"] } : entry,
    );
    expect(
      validateTestStrategyRegistry(stale, path => path !== "gone.test.ts"),
    ).toContain("effects-order: owner test gone.test.ts does not exist");
    const bare = TEST_STRATEGY_REGISTRY.map(entry =>
      entry.id === "view-golden" ? { ...entry, ownerTests: [] } : entry,
    );
    expect(validateTestStrategyRegistry(bare, accept)).toContain(
      "view-golden: covered without an owner test",
    );
    const unexplained = TEST_STRATEGY_REGISTRY.map(entry =>
      entry.id === "parity" ? { ...entry, gapReason: "" } : entry,
    );
    expect(validateTestStrategyRegistry(unexplained, accept)).toContain(
      "parity: partial needs a gap reason",
    );
  });

  it("rejects an empty table and an unknown status", () => {
    expect(validateTestStrategyRegistry([], () => true)).toEqual([
      "the test-strategy registry is empty",
    ]);
    const bad = TEST_STRATEGY_REGISTRY.map(entry =>
      entry.id === "parity"
        ? {
            ...entry,
            status:
              asInvalidInput<(typeof TEST_STRATEGY_REGISTRY)[number]["status"]>("done"),
          }
        : entry,
    );
    expect(validateTestStrategyRegistry(bad, () => true)).toContain(
      "parity: unknown status done",
    );
  });

  it("rejects a duplicate id and an unknown id", () => {
    const accept = () => true;
    expect(
      validateTestStrategyRegistry(
        [...TEST_STRATEGY_REGISTRY, TEST_STRATEGY_REGISTRY[0]],
        accept,
      ),
    ).toContain("a strategy id is declared twice");
    const ghost = [
      ...TEST_STRATEGY_REGISTRY,
      {
        ...TEST_STRATEGY_REGISTRY[0],
        id: asInvalidInput<(typeof TEST_STRATEGY_REGISTRY)[number]["id"]>("ghost"),
      },
    ];
    expect(validateTestStrategyRegistry(ghost, accept)).toContain(
      "ghost: unknown strategy id",
    );
  });
});

describe("stage invariant refs (I1-I8)", () => {
  const withStage = (id: StageEntry["id"], patch: Partial<StageEntry>): StageEntry[] =>
    STAGE_REGISTRY.map(entry => (entry.id === id ? { ...entry, ...patch } : entry));
  const check = (
    stages: readonly StageEntry[] = STAGE_REGISTRY,
    unstaged = UNSTAGED_INVARIANTS,
  ): string[] => validateStageInvariantRefs(stages, INVARIANTS, unstaged);

  it("the tracked tables are green", () => {
    expect(check()).toEqual([]);
  });

  it("rejects a ref to a missing invariant (I1)", () => {
    expect(check(withStage("A", { invariantRefs: [{ id: 0 }] }))).toContain(
      "A: invariant #0 does not exist",
    );
  });

  it("rejects a duplicate ref inside one stage (I2)", () => {
    expect(check(withStage("A", { invariantRefs: [{ id: 1 }, { id: 1 }] }))).toContain(
      "A: invariant #1 referenced twice",
    );
  });

  it("rejects a guarded ref with no shared owner guard and no residual note", () => {
    expect(check(withStage("D", { invariantRefs: [{ id: 5 }] }))).toContain(
      "D: invariant #5 shares no owner guard and has no residual",
    );
  });

  it("rejects a residual without a § anchor or with a short reason (I4)", () => {
    const residual = (designRef: string, reason: string) =>
      withStage("D", { invariantRefs: [{ id: 5, residual: { designRef, reason } }] });
    expect(check(residual("8.5", "0123456789012345678901234"))).toContain(
      "D: invariant #5 residual designRef must be design:<n>[.<n>]",
    );
    expect(check(residual("design:8.5", "too short"))).toContain(
      "D: invariant #5 residual reason shorter than 20 characters",
    );
  });

  it("rejects a residual that a shared owner guard already covers (I5)", () => {
    expect(
      check(
        withStage("A", {
          invariantRefs: [
            {
              id: 1,
              residual: {
                designRef: "design:8.1",
                reason: "0123456789012345678901234",
              },
            },
          ],
        }),
      ),
    ).toContain("A: invariant #1 residual is stale: an owner guard already covers it");
  });

  it("rejects an invariant no stage references and no unstaged entry covers (I6)", () => {
    const withoutSeven = Object.fromEntries(
      Object.entries(UNSTAGED_INVARIANTS).filter(([id]) => id !== "7"),
    ) as typeof UNSTAGED_INVARIANTS;
    expect(check(STAGE_REGISTRY, withoutSeven)).toContain(
      "#7: invariant is not referenced by any stage and not in UNSTAGED_INVARIANTS",
    );
  });

  it("rejects a bad unstaged waiver and a referenced unstaged id (I6 teeth)", () => {
    const waiver = (designRef: string, reason: string) => ({
      ...UNSTAGED_INVARIANTS,
      "7": { designRef, reason },
    });
    expect(check(STAGE_REGISTRY, waiver("8.5", "0123456789012345678901234"))).toContain(
      "#7: unstaged designRef must be design:<n>[.<n>]",
    );
    expect(check(STAGE_REGISTRY, waiver("design:8.5", "too short"))).toContain(
      "#7: unstaged reason shorter than 20 characters",
    );
    const referencedId = STAGE_REGISTRY.flatMap(stage =>
      stage.invariantRefs.map(ref => ref.id),
    )[0];
    expect(
      check(STAGE_REGISTRY, {
        ...UNSTAGED_INVARIANTS,
        [referencedId]: {
          designRef: "design:8.5",
          reason: "0123456789012345678901234",
        },
      }),
    ).toContain(`#${referencedId}: listed as unstaged but referenced by a stage`);
  });

  it("rejects a done stage with no refs (I7)", () => {
    expect(check(withStage("A", { invariantRefs: [] }))).toContain(
      "A: done stage references no invariant",
    );
  });

  it("rejects a non-integer ref id (I8)", () => {
    expect(check(withStage("A", { invariantRefs: [{ id: 1.5 }] }))).toContain(
      "A: invariant ref 1.5 is not an integer id",
    );
  });
});
