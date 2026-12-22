// test/js/guard/control-multiplicity - one first-party control instance per map.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
//
// The owner registry can carry several handles for one namespace (`multi`), but
// a first-party control has no per-instance identity for its storage key,
// overlay id, DOM id, mode key or filter host, so `defineControl` declares it
// `single`. This guard keeps the policy declarative instead of implied: every
// production `defineControl` call site is exactly one roster entry, each entry
// declares one owner namespace and at most one multiplicity, and `multi` is an
// exact empty allowlist where every future entry needs a reason. It also pins
// the two defaults (first-party single, public registerOwner multi) and the
// retired LayerControl entry gate, so a silent flip is RED here rather than a
// behaviour change discovered by a browser test.
import { nonVacuous } from "./shared/guardHygiene.js";
import {
  objectLiteralAt,
  stripComments,
  walkProductionTs,
} from "./shared/source-scan.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPONENTS } from "#core/lifecycle/index.js";

type ProductionSources = ReadonlyMap<string, string>;

/** One `defineControl(...)` call and the spec object literal it was given. */
type CallSite = {
  readonly file: string;
  readonly spec: string | null;
};

/** The policy-relevant facts of one control entry. */
type ControlEntry = {
  readonly name: string;
  readonly multiplicity?: string;
};

type EntryScan = ControlEntry & {
  readonly file: string;
  readonly callCount: number;
  readonly specFound: boolean;
  readonly multiplicityDeclarations: number;
  readonly ownerNamespaceCalls: number;
};

const REPO_ROOT = process.cwd();
const JS_ROOT = "foliplus/js";
const DEFINE_CONTROL_FILE = `${JS_ROOT}/core/lifecycle/defineControl.ts`;

/** The one entry module per roster control. */
const entryFile = (name: string): string => `${JS_ROOT}/control/${name}/index.ts`;

const posix = (file: string): string => file.split("\\").join("/");

const productionSources = (): ProductionSources =>
  new Map(
    walkProductionTs(JS_ROOT).map(file => [posix(file), readFileSync(file, "utf-8")]),
  );

// Read once: every test judges the same tree, and a guard that re-walked the
// checkout per assertion could disagree with itself mid-run.
const PRODUCTION = productionSources();

// `defineControl` is generic: `defineControl<M, C>({ ... })`. The import line
// has no `(` after the name, so it never matches; the declaration in
// defineControl.ts has ` = ` before the type parameters, so it does not either
// (the explicit self filter below keeps that true if the declaration changes).
const DEFINE_CONTROL_CALL = /defineControl(?:<[^(]*>)?\s*\(/g;

const defineControlCallSites = (sources: ProductionSources): CallSite[] => {
  const sites: CallSite[] = [];
  for (const [file, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    const code = stripComments(source);
    for (const match of code.matchAll(DEFINE_CONTROL_CALL)) {
      const afterCall = (match.index ?? 0) + match[0].length;
      sites.push({ file, spec: objectLiteralAt(code, afterCall) });
    }
  }
  return sites;
};

const scanControlEntries = (
  sources: ProductionSources,
  roster: readonly string[],
): EntryScan[] =>
  [...roster].sort().map(name => {
    const file = entryFile(name);
    const source = sources.get(file);
    const sites =
      source === undefined ? [] : defineControlCallSites(new Map([[file, source]]));
    const spec = sites.length === 1 ? (sites[0]?.spec ?? null) : null;
    const specText = spec ?? "";
    const declared = [...specText.matchAll(/\bmultiplicity\s*:\s*"([^"]+)"/g)];
    return {
      name,
      file,
      callCount: sites.length,
      specFound: spec !== null,
      multiplicity: declared[0]?.[1],
      multiplicityDeclarations: declared.length,
      ownerNamespaceCalls: [...specText.matchAll(/\bcoreOwnerNamespace\s*\(/g)].length,
    };
  });

/** Problems with how an entry declares itself: a parse failure is never read
 *  as "declared nothing", which would silently fall back to the default. */
const entryScanProblems = (entries: readonly EntryScan[]): string[] =>
  entries.flatMap(entry => {
    const problems: string[] = [];
    if (entry.callCount !== 1) {
      problems.push(
        `${entry.name}: expected exactly one defineControl call, found ${entry.callCount}`,
      );
    }
    if (!entry.specFound) {
      problems.push(`${entry.name}: defineControl spec object was not parsed`);
    }
    if (entry.multiplicityDeclarations > 1) {
      problems.push(
        `${entry.name}: declares multiplicity ${entry.multiplicityDeclarations} times`,
      );
    }
    if (entry.ownerNamespaceCalls !== 1) {
      problems.push(
        `${entry.name}: declares ${entry.ownerNamespaceCalls} coreOwnerNamespace calls, expected exactly one`,
      );
    }
    return problems;
  });

const MULTIPLICITY_VALUES = new Set(["single", "multi"]);

/** Shortest reason that actually says something; a bare "why" or "todo" is
 *  not a decision. */
const MIN_ALLOWLIST_REASON = 10;

/** Controls allowed to mount more than one instance per map. The empty table is
 *  the policy, not an omission: `multi` is only sound when the component has
 *  real per-instance identity (storage key, overlay id, DOM id, mode key and
 *  filter host all carry the instance id) and double-IIFE browser evidence.
 *  Neither exists today, so adding an entry is a reviewed decision: write the
 *  reason here, and the stale checks below keep it from rotting. */
const MULTI_ALLOWLIST: Readonly<Record<string, string>> = {};

/** Policy problems for one scanned roster: an unlisted `multi`, an unknown
 *  value, or an allowlist entry that is stale or reasonless. */
const multiplicityProblems = (
  entries: readonly ControlEntry[],
  allowlist: Readonly<Record<string, string>>,
): string[] => {
  const problems: string[] = [];
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  for (const entry of entries) {
    const value = entry.multiplicity;
    if (value !== undefined && !MULTIPLICITY_VALUES.has(value)) {
      problems.push(`${entry.name}: unknown multiplicity "${value}"`);
    } else if (value === "multi" && !(entry.name in allowlist)) {
      problems.push(
        `${entry.name}: declares multiplicity "multi" without an allowlist decision`,
      );
    }
  }
  for (const [name, reason] of Object.entries(allowlist)) {
    const entry = byName.get(name);
    if (entry === undefined) {
      problems.push(`${name}: allowlist entry names no first-party control (stale)`);
      continue;
    }
    if (entry.multiplicity !== "multi") {
      problems.push(
        `${name}: allowlist entry is stale, entry does not declare "multi"`,
      );
    }
    if (reason.trim().length < MIN_ALLOWLIST_REASON) {
      problems.push(`${name}: allowlist entry needs a reason`);
    }
  }
  return problems;
};

type SourcePin = {
  readonly file: string;
  readonly pattern: RegExp;
  readonly expected: number;
  readonly why: string;
};

/** The driftable facts behind the policy, each with exactly one expected site.
 *  They are shape-coupled to A1 on purpose: if an implementation renames the
 *  static or moves the default, this guard must be updated with it instead of
 *  quietly passing. */
const DEFAULT_PINS: readonly SourcePin[] = [
  {
    file: DEFINE_CONTROL_FILE,
    pattern: /\bmultiplicity\s*=\s*"single"/g,
    expected: 1,
    why: "defineControl defaults a first-party owner to single",
  },
  {
    file: DEFINE_CONTROL_FILE,
    pattern: /"ownerMultiplicity"/g,
    expected: 1,
    why: "the spec multiplicity lands on the class static",
  },
  {
    file: `${JS_ROOT}/core/controlIdentity.ts`,
    pattern: /descriptor\.multiplicity\s*\?\?\s*"multi"/g,
    expected: 1,
    why: "public registerOwner keeps the multi default",
  },
  {
    file: `${JS_ROOT}/core/controlIdentity.ts`,
    pattern: /type\s+OwnerMultiplicity\s*=\s*"single"\s*\|\s*"multi"/g,
    expected: 1,
    why: "the multiplicity vocabulary has exactly two values",
  },
  {
    file: `${JS_ROOT}/BaseControl.ts`,
    pattern: /\bCtor\.ownerMultiplicity\s*\?/g,
    expected: 1,
    why: "the declared multiplicity reaches the owner descriptor",
  },
  {
    file: `${JS_ROOT}/BaseControl.ts`,
    pattern: /instanceof OwnerAlreadyMountedError/g,
    expected: 1,
    why: "only the single-owner refusal is caught and turned into a hint",
  },
  {
    file: `${JS_ROOT}/BaseControl.ts`,
    pattern: /this\.onOwnerRefused\(\)/g,
    expected: 1,
    why: "the refusal hint has one call site",
  },
];

/** The hint text has one source: the common locale table is read through one
 *  key literal in one production file. */
const SINGLE_CONTROL_HINT = /"foliplus\.single_control"/g;

const pinProblems = (sources: ProductionSources): string[] => {
  const problems: string[] = [];
  for (const pin of DEFAULT_PINS) {
    const source = sources.get(pin.file);
    if (source === undefined) {
      problems.push(`${pin.file}: missing pin target`);
      continue;
    }
    const count = [...stripComments(source).matchAll(pin.pattern)].length;
    if (count !== pin.expected) {
      problems.push(
        `${pin.file}: ${pin.why} (pin ${pin.pattern.source} matched ${count}, expected ${pin.expected})`,
      );
    }
  }
  const hintFiles = [...sources].flatMap(([file, source]) =>
    [...stripComments(source).matchAll(SINGLE_CONTROL_HINT)].map(() => file),
  );
  if (hintFiles.length !== 1 || hintFiles[0] !== DEFINE_CONTROL_FILE) {
    problems.push(
      `the refused-instance hint text has one source, in ${DEFINE_CONTROL_FILE}; found ${JSON.stringify(hintFiles)}`,
    );
  }
  return problems;
};

/** Symbols the A1 policy retired. Zero means the policy is the only gate: a
 *  second private gate would refuse before the owner could explain why. */
const RETIRED_PINS: readonly { file?: string; token: string; why: string }[] = [
  {
    token: "claimLayerControlEntry",
    why: "the private LayerControl entry gate is retired; the owner policy is the only gate",
  },
  {
    file: `${JS_ROOT}/control/LayerControl/index.ts`,
    token: "hasLayerControl",
    why: "the entry constructs unconditionally; hasLayerControl stays a LayerAPI query",
  },
];

const retiredGateProblems = (sources: ProductionSources): string[] => {
  const problems: string[] = [];
  for (const pin of RETIRED_PINS) {
    const hits = [...sources]
      .filter(([file]) => pin.file === undefined || file === pin.file)
      .flatMap(([file, source]) =>
        [...stripComments(source).matchAll(new RegExp(`\\b${pin.token}\\b`, "g"))].map(
          () => file,
        ),
      );
    if (hits.length > 0) {
      problems.push(`${pin.token}: ${pin.why} (still found in ${hits.join(", ")})`);
    }
  }
  return problems;
};

describe("control multiplicity policy", () => {
  it("scans every first-party control entry", () => {
    const roster = nonVacuous(Object.keys(COMPONENTS), "first-party component roster");
    expect(roster).toContain("HeatmapControl");
    const entries = scanControlEntries(PRODUCTION, roster);
    expect(entries.map(entry => entry.name)).toEqual([...roster].sort());
    for (const entry of entries) {
      expect(existsSync(resolve(REPO_ROOT, entry.file)), entry.file).toBe(true);
    }
    expect(entryScanProblems(entries)).toEqual([]);
    const callFiles = nonVacuous(
      defineControlCallSites(PRODUCTION)
        .map(site => site.file)
        .filter(file => file !== DEFINE_CONTROL_FILE),
      "production defineControl call sites",
    );
    // A ninth call site, an aliased call or a moved entry breaks this equality.
    expect([...callFiles].sort()).toEqual(entries.map(entry => entry.file).sort());
  });

  it("keeps single as the default and only allowlists multi", () => {
    const entries = scanControlEntries(PRODUCTION, Object.keys(COMPONENTS));
    expect(multiplicityProblems(entries, MULTI_ALLOWLIST)).toEqual([]);
    // An allowlist entry must be a deliberate edit of this test, not a drive-by.
    expect(Object.keys(MULTI_ALLOWLIST)).toHaveLength(0);
  });

  it("keeps the public and first-party defaults on their sides", () => {
    expect(pinProblems(PRODUCTION)).toEqual([]);
  });

  it("keeps the retired LayerControl entry gate retired", () => {
    expect(retiredGateProblems(PRODUCTION)).toEqual([]);
  });

  it("turns RED on an unlisted multi declaration", () => {
    const problems = multiplicityProblems(
      [{ name: "HeatmapControl", multiplicity: "multi" }],
      {},
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("HeatmapControl");
    expect(problems[0]).toContain("without an allowlist decision");
  });

  it("turns RED on a stale or reasonless allowlist", () => {
    expect(multiplicityProblems([], { GhostControl: "a reviewed reason" })).toEqual([
      "GhostControl: allowlist entry names no first-party control (stale)",
    ]);
    expect(
      multiplicityProblems([{ name: "HeatmapControl", multiplicity: "multi" }], {
        HeatmapControl: " ",
      }),
    ).toEqual(["HeatmapControl: allowlist entry needs a reason"]);
    expect(
      multiplicityProblems([{ name: "HeatmapControl" }], {
        HeatmapControl: "a reviewed reason",
      }),
    ).toEqual([
      'HeatmapControl: allowlist entry is stale, entry does not declare "multi"',
    ]);
  });

  it("turns RED on an unknown multiplicity", () => {
    expect(
      multiplicityProblems([{ name: "HeatmapControl", multiplicity: "sometimes" }], {}),
    ).toEqual(['HeatmapControl: unknown multiplicity "sometimes"']);
  });

  it("turns RED when the default flips", () => {
    const source = PRODUCTION.get(DEFINE_CONTROL_FILE);
    expect(source).toBeDefined();
    // Counter-proof: the pin is green before the injection.
    expect(pinProblems(PRODUCTION)).toEqual([]);
    const flipped = new Map(PRODUCTION).set(
      DEFINE_CONTROL_FILE,
      (source ?? "").replace('multiplicity = "single"', 'multiplicity = "multi"'),
    );
    const problems = pinProblems(flipped);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      "defineControl defaults a first-party owner to single",
    );
  });

  it("turns RED on a malformed entry spec", () => {
    const sources = new Map([
      [
        entryFile("HeatmapControl"),
        "const HeatmapControl = defineControl<unknown, ConfigHeatmap>({ config: CONFIG as never,",
      ],
      [
        entryFile("MeasureControl"),
        "const A = defineControl({ config });\nconst B = defineControl({ config });",
      ],
      [entryFile("ScaleControl"), "const ScaleControl = 1;"],
    ]);
    const problems = entryScanProblems(
      scanControlEntries(sources, ["HeatmapControl", "MeasureControl", "ScaleControl"]),
    );
    expect(problems).toContain(
      "HeatmapControl: defineControl spec object was not parsed",
    );
    expect(problems).toContain(
      "MeasureControl: expected exactly one defineControl call, found 2",
    );
    expect(problems).toContain(
      "ScaleControl: expected exactly one defineControl call, found 0",
    );
  });
});
