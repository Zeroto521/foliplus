// test/js/guard/dimension-registry — one table owns what a dimension is.
//
// DIMENSION_REGISTRY (core/layer/command/dimensionRegistry.ts) is the single source
// for dimension keys, intent keys and their live/parse rules.
// LIVE, STYLE_KEYS, PARSE_OVERRIDE and OVERRIDE_VALUES are derived from it; the
// control-side STYLE_DIM_TABLE and the runtime LayerDimension registry must
// agree with it. This guard pins the derived projections, the persisted
// override order (observable in storage), the table's key set, and the fact
// that no second hand-written table reappears elsewhere.
import { dimensionOf } from "../control/LayerControl/ui/style/dimensionLookup.js";
import { walkFiles, walkProductionTs } from "./kit/sourceScan.js";
import { codeOnlyLiterals } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DIM,
  DIMENSION_REGISTRY,
  INTENT,
  PUBLIC_STYLE_PATCH,
  type StylePatchDomain,
  dimensionOfIntentKey,
} from "#core/layer/index.js";
import {
  LIVE,
  OVERRIDE_VALUES,
  PARSE_OVERRIDE,
  STYLE_KEYS,
  intentKeysOf,
} from "#control/LayerControl/domain/dimensionVocabulary.js";
import "#control/LayerControl/ui/style/border.js";
import { STYLE_DIM_TABLE } from "#control/LayerControl/ui/style/dimTable.js";
import "#control/LayerControl/ui/style/fill.js";
import "#control/LayerControl/ui/style/icon.js";
import "#control/LayerControl/ui/style/iconColor.js";
import "#control/LayerControl/ui/style/labelDimension.js";
import "#control/LayerControl/ui/style/markerColor.js";
import "#control/LayerControl/ui/style/opacity.js";
import {
  getDimension,
  listDimensions,
} from "#control/LayerControl/ui/style/registry.js";
import "#control/LayerControl/ui/style/size.js";
import "#control/LayerControl/ui/style/zoomRange.js";

const ROOT = process.cwd();
const REGISTRY = "foliplus/js/core/layer/command/dimensionRegistry.ts";
const DERIVATION = "foliplus/js/control/LayerControl/domain/dimensionVocabulary.ts";
const STYLE_QUERY = "foliplus/js/control/LayerControl/domain/styleQuery.ts";
const STYLE_UI = "foliplus/js/control/LayerControl/ui/style/index.ts";
const LOOKUP = "test/js/control/LayerControl/ui/style/dimensionLookup.ts";
const LOOKUP_NEEDLE = "getDimension";

/** Count `getDimension(...)!` sites in one source, including a generic type argument. */
const assertedLookups = (src: string): number => {
  const text = codeOnlyLiterals(src);
  let count = 0;
  for (
    let at = text.indexOf(LOOKUP_NEEDLE);
    at >= 0;
    at = text.indexOf(LOOKUP_NEEDLE, at + 1)
  ) {
    let i = at + LOOKUP_NEEDLE.length;
    if (text.charAt(i) === "<") {
      let angles = 0;
      for (; i < text.length; i += 1) {
        if (text.charAt(i) === "<") angles += 1;
        else if (text.charAt(i) === ">") {
          angles -= 1;
          if (angles === 0) {
            i += 1;
            break;
          }
        }
      }
    }
    if (text.charAt(i) !== "(") continue;
    let depth = 0;
    for (; i < text.length; i += 1) {
      if (text.charAt(i) === "(") depth += 1;
      else if (text.charAt(i) === ")") {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      }
    }
    while (i < text.length && /\s/.test(text.charAt(i))) i += 1;
    if (text.charAt(i) === "!") count += 1;
  }
  return count;
};

/** Asserted lookups belong to the helper: at most one there, none anywhere else. */
const lookupProblems = (
  sources: ReadonlyMap<string, string>,
  helper: string,
): string[] => {
  const problems: string[] = [];
  for (const [file, src] of sources) {
    const hits = assertedLookups(src);
    if (hits === 0) continue;
    if (file === helper) {
      if (hits > 1) problems.push(`${file}: ${hits} asserted lookups (at most 1)`);
    } else {
      problems.push(`${file}: ${hits} asserted lookup(s) - use dimensionOf`);
    }
  }
  if (!(sources.get(helper) ?? "").includes(LOOKUP_NEEDLE)) {
    problems.push(`${helper}: the helper no longer looks up the registry`);
  }
  return problems;
};

/** The persisted override order is observable: parseLayerState pushes keys in
 *  this order, so a reorder changes the stored array. Pin the historical order
 *  (visible first, then fill, border, opacity, zoomRange, size, icon family). */
const PERSISTED_ORDER = [
  "isVisible",
  "fillColor",
  "fillOpacity",
  "fillValue",
  "fillStyleMode",
  "borderColor",
  "borderWeight",
  "borderValue",
  "borderStyleMode",
  "opacity",
  "zoomRange",
  "size",
  "icon",
  "iconColor",
  "iconColorOpacity",
  "markerColor",
  "markerColorOpacity",
] as const;

const tableSource = (): string => readFileSync(resolve(ROOT, REGISTRY), "utf8");

const tableBody = (): string => {
  const src = tableSource();
  return src.slice(
    src.indexOf("const DIMENSION_REGISTRY = ["),
    src.indexOf("] as const satisfies"),
  );
};

const tableKeys = (): string[] =>
  [...tableBody().matchAll(/key: (?:DIM\.(\w+)|"([^"]+)")/g)].map(match =>
    match[1] ? DIM[match[1] as keyof typeof DIM] : match[2],
  );

/** The public patch domains declared by `type LayerStylePatch = { ... }`.
 *  Anchored on the declaration so a comment or an unrelated object cannot
 *  satisfy the scan. */
const layerStylePatchKeys = (src: string): string[] => {
  const block = /type LayerStylePatch = \{([\s\S]*?)\n\};/.exec(src)?.[1];
  if (block === undefined) return [];
  return [...block.matchAll(/^\s{2}(\w+)\??:/gm)].map(match => match[1]!);
};

/** The public style surface: the one read and the one write. */
const STYLE_SURFACE = ["getStyle", "setStyle"];

/** A member that names the style surface or any DIM dimension, by the DIM
 *  vocabulary rather than a hand-kept name list: a future `setFill` /
 *  `setIcon` cannot slip past a `/style/` filter. */
const looksStyleMember = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    lower.includes("style") ||
    Object.values(DIM).some(dim => lower.includes(String(dim).toLowerCase()))
  );
};

/** The style-related members of the public LayerApi interface. */
const layerApiStyleMembers = (src: string): string[] => {
  const block = /interface LayerApi \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
  return [...block.matchAll(/^\s{2}(\w+)\??[:(]/gm)]
    .map(match => match[1]!)
    .filter(looksStyleMember)
    .sort();
};

describe("dimension registry table", () => {
  it("has one row per DIM key plus the non-panel dimensions", () => {
    const keys = tableKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter(key => key !== "isVisible" && key !== "name").sort()).toEqual(
      Object.values(DIM).sort(),
    );
    expect(keys.filter(key => key === "isVisible")).toHaveLength(1);
    expect(keys.filter(key => key === "name")).toHaveLength(1);
    expect(keys).toHaveLength(11);
  });

  it("pins the exact key set: DIM plus the two non-dimension entries", () => {
    // Exact set equality, not a length shortcut: a deleted row and a ghost row
    // both fail here. Compared sorted because the table's declared order is
    // visible-first, not DIM order.
    expect([...DIMENSION_REGISTRY.map(row => row.key)].sort()).toEqual(
      [...Object.values(DIM), "isVisible", "name"].sort(),
    );
  });

  it("turns RED on a deleted row and on a ghost row", () => {
    // Pure projection: the two injections never touch the real table.
    const problems = (keys: readonly string[]): string[] => {
      const expected = new Set<string>([...Object.values(DIM), "isVisible", "name"]);
      const actual = new Set(keys);
      return [
        ...[...expected].filter(key => !actual.has(key)).map(key => `missing ${key}`),
        ...[...actual].filter(key => !expected.has(key)).map(key => `ghost ${key}`),
      ];
    };
    const real = DIMENSION_REGISTRY.map(row => row.key);
    expect(problems(real)).toEqual([]);
    expect(problems(real.filter(key => key !== DIM.OPACITY))).toEqual([
      `missing ${DIM.OPACITY}`,
    ]);
    expect(problems([...real, "phantom"])).toEqual(["ghost phantom"]);
  });

  it("declares one capability per DIM row and none for the non-dimension rows", () => {
    const dims = Object.values(DIM) as readonly string[];
    const rows = DIMENSION_REGISTRY.filter(row => dims.includes(row.key));
    const slots = rows.map(row => row.capability);
    expect(slots.every(slot => slot !== null)).toBe(true);
    // One slot per dim: a copy-paste that reads a neighbour's slot is a RED.
    expect(new Set(slots).size).toBe(rows.length);
    for (const extra of DIMENSION_REGISTRY.filter(row => !dims.includes(row.key))) {
      expect(extra.capability).toBeNull();
    }
  });

  it("keeps every intent key in LIVE, with no key owned twice", () => {
    expect([...Object.keys(LIVE)].sort()).toEqual([...Object.values(INTENT)].sort());
    for (const key of Object.values(INTENT)) {
      expect(typeof LIVE[key], key).toBe("function");
    }
  });

  it("derives provenance and parse tables from the same rows", () => {
    expect(Object.keys(STYLE_KEYS)).toEqual([...PERSISTED_ORDER]);
    expect(OVERRIDE_VALUES).toEqual([...PERSISTED_ORDER]);
    expect(Object.keys(PARSE_OVERRIDE)).toEqual([...PERSISTED_ORDER]);
    for (const key of PERSISTED_ORDER) {
      expect(typeof PARSE_OVERRIDE[key], key).toBe("function");
      // A parser that throws on an empty record would take the whole load down.
      expect(() => PARSE_OVERRIDE[key]({}), key).not.toThrow();
    }
  });
});

type IntentRow = {
  key: string;
  intent: readonly { key: string; provenance?: boolean }[];
};
type DimensionDescriptor = { key: string };

/** Every disagreement between the registry rows and the table projection:
 *  an intent key owned twice, or a row whose declared intent keys differ from
 *  the projection `intentKeysOf` derives for its dimension. A descriptor no
 *  longer carries intentKeys (the registry derives them), so the check runs on
 *  the rows, which are the one table that owns the mapping. */
const intentMismatches = (
  rows: readonly IntentRow[],
  _descriptors: ReadonlyMap<string, DimensionDescriptor>,
  project: (dimKey: string) => readonly string[] = intentKeysOf,
): string[] => {
  const problems: string[] = [];
  const owners = new Map<string, string>();
  for (const row of rows) {
    for (const spec of row.intent) {
      const previous = owners.get(spec.key);
      if (previous !== undefined) {
        problems.push(`${spec.key}: owned by ${previous} and ${row.key}`);
      }
      owners.set(spec.key, row.key);
    }
    const expected = [...project(row.key)].sort();
    const actual = row.intent
      .filter(spec => spec.provenance)
      .map(spec => spec.key)
      .sort();
    if (actual.join("|") !== expected.join("|")) {
      problems.push(`${row.key}: intent [${actual}] != table [${expected}]`);
    }
  }
  return problems;
};

describe("control-side table and descriptors", () => {
  it("covers exactly the panel dimensions", () => {
    expect(new Set(STYLE_DIM_TABLE.map(spec => spec.key))).toEqual(
      new Set(Object.values(DIM)),
    );
    expect(STYLE_DIM_TABLE).toHaveLength(9);
    // Every DIM key the table declares is a panel row in the control table.
    for (const key of tableKeys()) {
      if (key === "isVisible" || key === "name") continue;
      expect(
        STYLE_DIM_TABLE.some(spec => spec.key === key),
        key,
      ).toBe(true);
    }
  });

  it("registers exactly the panel dimensions, once each", () => {
    const registered = listDimensions().map(dimension => dimension.key);
    expect(new Set(registered).size).toBe(registered.length);
    expect(new Set(registered)).toEqual(new Set(Object.values(DIM)));
  });

  it("takes intent keys from the core table, not the panel table", () => {
    // The panel binding carries panel facts only: a row with intentKeys would
    // be the hand-copied second source this derivation removed.
    for (const spec of STYLE_DIM_TABLE) {
      expect(spec, spec.key).not.toHaveProperty("intentKeys");
    }
    // End-to-end: a style-value dimension that owns keys gets the derived
    // valueSource (the provenance answer), never a hand-carried list.
    expect(intentKeysOf(DIM.OPACITY)).toEqual([INTENT.OPACITY]);
    expect(getDimension(DIM.OPACITY)?.valueSource).toBeDefined();
    // Unknown keys are total by contract: dimensions are extensible at
    // runtime, so a probe before registration returns [] instead of throwing.
    // The price is that a misspelled DIM key is silent; callers stay literal.
    expect(intentKeysOf("not-a-registered-dimension")).toEqual([]);
  });

  it("keeps every dimension's intentKeys equal to the table projection", () => {
    const descriptors = new Map<string, DimensionDescriptor>(
      Object.values(DIM).map(key => [key, dimensionOf(key)]),
    );
    expect(descriptors.size).toBe(Object.values(DIM).length);
    expect(intentMismatches(DIMENSION_REGISTRY, descriptors)).toEqual([]);
    for (const row of DIMENSION_REGISTRY) {
      // Declaration order IS the contract (the panel renders in it), so this
      // compares unsorted: a harmless-looking reorder is a real change.
      const provenance = row.intent
        .filter(spec => spec.provenance)
        .map(spec => spec.key);
      expect([...intentKeysOf(row.key)], row.key).toEqual(provenance);
      for (const spec of row.intent) {
        expect(dimensionOfIntentKey(spec.key), spec.key).toBe(row.key);
      }
    }
  });

  it("catches a wrong non-opacity intent set that the opacity-only check misses", () => {
    const descriptors = new Map<string, DimensionDescriptor>(
      Object.values(DIM).map(key => [key, dimensionOf(key)]),
    );
    // Inject a wrong SIZE row: its declared intent keys no longer match the
    // table projection, which the row-side check below must catch.
    const wrongRows = DIMENSION_REGISTRY.map(row =>
      row.key === DIM.SIZE ? { ...row, intent: [] } : row,
    );
    expect(
      intentMismatches(wrongRows, descriptors).some(problem =>
        problem.startsWith(DIM.SIZE),
      ),
    ).toBe(true);
    // The old assertion sampled OPACITY only, so it stays green under this injection.
    const opacityOnly = (rows: readonly IntentRow[]): string[] => {
      const row = rows.find(candidate => candidate.key === DIM.OPACITY)!;
      const expected = row.intent
        .filter(spec => spec.provenance)
        .map(spec => spec.key)
        .sort();
      const actual = [...intentKeysOf(DIM.OPACITY)].sort();
      return actual.join("|") === expected.join("|") ? [] : [DIM.OPACITY];
    };
    expect(opacityOnly(wrongRows)).toEqual([]);
  });

  it("fails by key name when a dimension is not registered", () => {
    expect(() => dimensionOf("not-a-registered-dimension")).toThrow(
      'style dimension "not-a-registered-dimension" is not registered',
    );
  });

  it(
    "keeps asserted registry lookups inside the one named helper",
    { timeout: 30_000 },
    () => {
      const files = [...walkFiles(resolve(ROOT, "test/js"), { extensions: [".ts"] })];
      expect(files.length).toBeGreaterThan(300);
      const sources = new Map(
        files.map(file => [
          relative(ROOT, file).replace(/\\/g, "/"),
          readFileSync(file, "utf8"),
        ]),
      );
      expect(lookupProblems(sources, LOOKUP)).toEqual([]);
      // Teeth: one asserted lookup outside the helper, or two inside it, is RED.
      const outside = new Map(sources);
      outside.set("test/js/probe.test.ts", "const x = getDimension(K)!;");
      expect(lookupProblems(outside, LOOKUP)).toEqual([
        "test/js/probe.test.ts: 1 asserted lookup(s) - use dimensionOf",
      ]);
      const twice = new Map(sources);
      twice.set(LOOKUP, "getDimension(a)!; getDimension(b)!;");
      expect(lookupProblems(twice, LOOKUP)).toEqual([
        `${LOOKUP}: 2 asserted lookups (at most 1)`,
      ]);
      // Boundary: exactly one asserted lookup inside the helper is allowed.
      const once = new Map(sources);
      once.set(LOOKUP, `${sources.get(LOOKUP)}\ngetDimension(a)!;`);
      expect(lookupProblems(once, LOOKUP)).toEqual([]);
    },
  );
});

const DIMENSION_DIR = "foliplus/js/core/layer/resolve/dimension";

type ProviderAllowlistEntry = {
  symbol: string;
  owner: string;
  consumer: string;
  reason: string;
};

/** Provider seams the control side consumes but DimensionSpec deliberately
 *  does not model: that table declares read seams only. Every exported
 *  *FromProvider under resolve/dimension must appear here, every consumer
 *  must exist on disk, and a stale entry fails instead of silently widening
 *  the exception. */
const PROVIDER_ALLOWLIST: readonly ProviderAllowlistEntry[] = [
  {
    symbol: "borderPatchFromProvider",
    owner: `${DIMENSION_DIR}/border.ts`,
    consumer: STYLE_QUERY,
    reason: "style query reads the border provider patch for the panel",
  },
  {
    symbol: "borderPatchFromProvider",
    owner: `${DIMENSION_DIR}/border.ts`,
    consumer: STYLE_UI,
    reason: "the style panel applies the border provider patch to defaults",
  },
  {
    symbol: "labelPatchFromProvider",
    owner: `${DIMENSION_DIR}/label.ts`,
    consumer: STYLE_UI,
    reason: "the style panel applies the label provider patch to defaults",
  },
];

/** Every module under resolve/dimension, without extension. */
const readModules = (): string[] =>
  [...walkFiles(resolve(ROOT, DIMENSION_DIR), { extensions: [".ts"] })]
    .map(file => basename(file).slice(0, -3))
    .sort();

/** Exported VALUE names of one module, parsed from its export statements.
 *  `export type { ... }` blocks are skipped on purpose: a seam names a value,
 *  and a type name satisfying the check would make a ghost fn green. */
const exportedNames = (src: string): string[] => {
  const blocks = [...src.matchAll(/export (type )?\{([^}]*)\}/g)]
    .filter(match => match[1] === undefined)
    .flatMap(match => match[2].split(","))
    .map(entry =>
      entry
        .trim()
        .split(/\s+as\s+/)
        .pop()!
        .trim(),
    )
    .filter(Boolean);
  // An inline declaration is an export too: missing it would report a real
  // function as absent (a ghost in the other direction).
  const inline = [
    ...src.matchAll(/export (?:const|let|var|function|class) ([A-Za-z_$][\w$]*)/g),
  ].map(match => match[1]);
  return [...blocks, ...inline];
};

type Seam = { dim: string; module: string; functionName: string };
const readSeams = (): Seam[] =>
  DIMENSION_REGISTRY.flatMap(dim =>
    "read" in dim && dim.read.module !== null
      ? [{ dim: dim.key, module: dim.read.module, functionName: dim.read.functionName }]
      : [],
  );

/** Modules on disk that no dimension claims. */
const unclaimed = (modules: string[], seams: Seam[]): string[] =>
  modules.filter(module => !seams.some(seam => seam.module === module));

/** Seams whose function is not an export of the module they name. */
const unknownFns = (seams: Seam[], exportsOf: (module: string) => string[]): Seam[] =>
  seams.filter(seam => !exportsOf(seam.module).includes(seam.functionName));

const exportsOfModule = (module: string): string[] =>
  exportedNames(readFileSync(resolve(ROOT, DIMENSION_DIR, `${module}.ts`), "utf8"));

/** The test-side read-seam evidence spies the core barrel namespace: tests may
 *  not deep-import a core cluster module. That makes the evidence depend on
 *  the descriptor calling through `coreLayer.<fn>(`; the guard below pins that
 *  form so a switch to a named or direct import turns red instead of quietly
 *  changing what the spy intercepts. */
type SpyTarget = { ident: string; functionName: string };

const BARREL_SPEC = "#core/layer/index.js";
const DESCRIPTOR_DIR = "foliplus/js/control/LayerControl/ui/style";

/** Evidence targets that do not spy the barrel namespace. */
const spySourceProblems = (
  targets: readonly SpyTarget[],
  sources: ReadonlyMap<string, string>,
  seams: readonly Seam[],
): string[] => {
  const seamByFn = new Map(seams.map(seam => [seam.functionName, seam]));
  const problems: string[] = [];
  for (const target of targets) {
    if (!seamByFn.has(target.functionName)) continue;
    const actual = sources.get(target.ident);
    if (actual !== BARREL_SPEC) {
      problems.push(
        `${target.functionName}: spied through ${target.ident} (${actual ?? "no namespace import"}), expected ${BARREL_SPEC}`,
      );
    }
  }
  return problems;
};

/** Spied seams whose descriptor does not call through the barrel namespace. */
const namespaceCallProblems = (
  spied: readonly string[],
  files: ReadonlyMap<string, string>,
): string[] => {
  const problems: string[] = [];
  for (const fn of spied) {
    const viaNamespace = new RegExp(`coreLayer\\.${fn}\\s*\\(`);
    const bare = new RegExp(`(?<![\\w.$])${fn}\\s*\\(`);
    let calls = 0;
    for (const [file, src] of files) {
      // Call detection runs on the literals stripper this guard already owns
      // (comments and string contents are gone); the namespace import is
      // matched on the raw source because its specifier is a string literal.
      const body = codeOnlyLiterals(src);
      if (viaNamespace.test(body)) {
        calls++;
        if (!/import \* as coreLayer from "#core\/layer\/index\.js"/.test(src)) {
          problems.push(
            `${fn}: ${file} calls coreLayer.${fn} without importing the namespace`,
          );
        }
      }
      if (bare.test(body)) {
        problems.push(
          `${fn}: ${file} calls ${fn} directly instead of through the barrel namespace`,
        );
      }
    }
    if (calls === 0) problems.push(`${fn}: no descriptor calls coreLayer.${fn}`);
  }
  return problems;
};

type ProviderExport = { owner: string; symbol: string };

const providerExports = (
  modules: readonly string[],
  read: (path: string) => string,
): ProviderExport[] =>
  modules.flatMap(module => {
    const owner = `${DIMENSION_DIR}/${module}.ts`;
    return exportedNames(read(owner))
      .filter(symbol => /FromProvider$/.test(symbol))
      .map(symbol => ({ owner, symbol }));
  });

const unregisteredProviders = (
  exports: readonly ProviderExport[],
  allowlist: readonly ProviderAllowlistEntry[],
): string[] =>
  exports
    .filter(
      entry =>
        !allowlist.some(
          allowed => allowed.owner === entry.owner && allowed.symbol === entry.symbol,
        ),
    )
    .map(entry => `${entry.owner}: ${entry.symbol}`);

const providerProblems = (
  entries: readonly ProviderAllowlistEntry[],
  read: (path: string) => string | null,
  exportsOf: (path: string) => string[],
): string[] => {
  const problems: string[] = [];
  for (const entry of entries) {
    if (read(entry.owner) === null) {
      problems.push(`${entry.symbol}: owner ${entry.owner} is missing`);
    } else if (!exportsOf(entry.owner).includes(entry.symbol)) {
      problems.push(`${entry.symbol}: ${entry.owner} does not export it`);
    }
    const consumer = read(entry.consumer);
    if (consumer === null) {
      problems.push(`${entry.symbol}: consumer ${entry.consumer} is missing`);
    } else if (!new RegExp(`\\b${entry.symbol}\\b`).test(consumer)) {
      problems.push(`${entry.symbol}: ${entry.consumer} does not use it`);
    }
  }
  return problems;
};

const readOrNull = (path: string): string | null => {
  try {
    return readFileSync(resolve(ROOT, path), "utf8");
  } catch {
    return null;
  }
};

const exportsOfPath = (path: string): string[] => exportedNames(readOrNull(path) ?? "");

describe("provider seam allowlist", () => {
  it("registers every control-side provider export", () => {
    const exports = providerExports(readModules(), path =>
      readFileSync(resolve(ROOT, path), "utf8"),
    );
    expect(exports.length, "the provider scan must not be empty").toBeGreaterThan(0);
    expect(unregisteredProviders(exports, PROVIDER_ALLOWLIST)).toEqual([]);
  });

  it("keeps every allowlist entry live, not stale", () => {
    expect(providerProblems(PROVIDER_ALLOWLIST, readOrNull, exportsOfPath)).toEqual([]);
    // Teeth: a ghost entry is reported instead of silently accepted.
    expect(
      providerProblems(
        [
          {
            symbol: "ghostFromProvider",
            owner: `${DIMENSION_DIR}/border.ts`,
            consumer: STYLE_QUERY,
            reason: "probe",
          },
        ],
        readOrNull,
        exportsOfPath,
      ),
    ).not.toEqual([]);
  });
});

describe("dimension read seam", () => {
  it("claims every resolve/dimension module exactly once", () => {
    const modules = readModules();
    expect(modules.length, "the module walk must not be empty").toBeGreaterThan(0);
    const seams = readSeams();
    expect(new Set(seams.map(seam => seam.module)).size).toBe(seams.length);
    expect(new Set(seams.map(seam => seam.dim)).size).toBe(seams.length);
    // Every resolve/dimension module is claimed by exactly one dimension
    // read seam (burn-down complete: borderOf claimed the border module).
    expect(unclaimed(modules, seams)).toEqual([]);
    expect(seams.map(seam => seam.module).sort()).toEqual(modules);
  });

  it("names a real export of its module", () => {
    expect(unknownFns(readSeams(), exportsOfModule)).toEqual([]);
  });

  it("call-evidence spies the barrel and descriptors call every spied seam through it", () => {
    const suite = readFileSync(
      resolve(ROOT, "test/js/control/LayerControl/ui/style/dimensionReadSeam.test.ts"),
      "utf8",
    );
    const targets: SpyTarget[] = [
      ...suite.matchAll(/vi\.spyOn\((\w+),\s*"([A-Za-z]+)"\)/g),
    ].map(match => ({ ident: match[1], functionName: match[2] }));
    const sources = new Map(
      [...suite.matchAll(/import \* as (\w+) from "([^"]+)"/g)].map(
        match => [match[1], match[2]] as const,
      ),
    );
    const seams = readSeams();
    const evidence = targets.filter(target =>
      seams.some(seam => seam.functionName === target.functionName),
    );
    expect(
      evidence.length,
      "the suite must spy at least one read seam",
    ).toBeGreaterThan(0);
    expect(spySourceProblems(targets, sources, seams)).toEqual([]);
    const descriptors = new Map(
      [...walkFiles(resolve(ROOT, DESCRIPTOR_DIR), { extensions: [".ts"] })].map(
        file => [file, readFileSync(file, "utf8")] as const,
      ),
    );
    expect(descriptors.size).toBeGreaterThan(0);
    const spiedFns = [...new Set(evidence.map(target => target.functionName))];
    expect(namespaceCallProblems(spiedFns, descriptors)).toEqual([]);
    // Teeth: a non-barrel spy and a named/direct seam call are both reported.
    expect(
      spySourceProblems(
        [{ ident: "sizeSeam", functionName: "sizeOf" }],
        new Map([["sizeSeam", "#core/layer/resolve/dimension/size.js"]]),
        seams,
      ),
    ).toEqual([expect.stringContaining("expected #core/layer/index.js")]);
    expect(
      namespaceCallProblems(
        ["sizeOf"],
        new Map([
          [
            "probe.ts",
            'import * as coreLayer from "#core/layer/index.js";\nsizeOf({});',
          ],
        ]),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("sizeOf: probe.ts calls sizeOf directly"),
      ]),
    );
  });

  it("turns RED on an unclaimed module and a ghost function", () => {
    const seams = readSeams();
    expect(unclaimed([...readModules(), "ghost"], seams)).toEqual(["ghost"]);
    expect(
      unknownFns(
        [...seams, { dim: "ghost", module: "opacity", functionName: "ghostOf" }],
        exportsOfModule,
      ),
    ).toEqual([{ dim: "ghost", module: "opacity", functionName: "ghostOf" }]);
  });

  it("exportedNames reads inline declarations and skips type-only blocks", () => {
    const src = [
      "export const inlineConst = 1;",
      "export function inlineFn() {}",
      "export type { GhostType } from './ghost.js';",
      "export { blockValue };",
    ].join("\n");
    expect(exportedNames(src).sort()).toEqual([
      "blockValue",
      "inlineConst",
      "inlineFn",
    ]);
  });
});

describe("single source", () => {
  it("has one table and one derivation module, and no third copy", () => {
    const files = walkProductionTs(resolve(ROOT, "foliplus/js"));
    expect(files.length, "the production walk must not be empty").toBeGreaterThan(300);
    const relOf = (file: string) => relative(ROOT, file).split("\\").join("/");
    expect(files.map(relOf)).toContain(REGISTRY);
    expect(files.map(relOf)).toContain(DERIVATION);
    // The derivation module really holds the projections, so excluding it
    // below cannot turn the scan into a vacuous pass.
    const derivation = readFileSync(resolve(ROOT, DERIVATION), "utf8");
    for (const name of ["LIVE", "STYLE_KEYS", "PARSE_OVERRIDE", "OVERRIDE_VALUES"]) {
      expect(derivation, name).toContain(`const ${name}`);
    }
    const forbidden = /\bconst\s+(?:LIVE|STYLE_KEYS|PARSE_OVERRIDE)\b/;
    const hits = files
      .filter(file => {
        const rel = relOf(file);
        return rel !== REGISTRY && rel !== DERIVATION;
      })
      .filter(file => forbidden.test(readFileSync(file, "utf8")))
      .map(relOf);
    expect(hits).toEqual([]);
  });

  it("keeps the table's aggregate export shape", () => {
    const src = tableSource();
    expect(src).toContain("const DIMENSION_REGISTRY = [");
    expect(src).toContain("] as const satisfies readonly DimensionSpec[];");
  });
});

describe("dimension read contract", () => {
  type ReadRow = {
    module: string | null;
    functionName?: string;
    reason?: string;
  };
  const rows = (): { dim: string; read: ReadRow | undefined }[] =>
    DIMENSION_REGISTRY.map(row => ({
      dim: row.key,
      read: "read" in row ? row.read : undefined,
    }));
  const SEAMS: Record<string, string> = {
    isVisible: "visibilityOf",
    fill: "fillOf",
    border: "borderOf",
    opacity: "opacityOf",
    zoomRange: "zoomRangeOf",
    size: "sizeOf",
    icon: "glyphColorOf",
    iconColor: "iconColorOf",
    markerColor: "markerColorOf",
    label: "labelOf",
  };
  // `name` is the one remaining null read, and it is not a burn-down row:
  // it is a documented non-dimension (doc-to-author value, capability
  // null, never in DIM_ORDER), so it keeps its null permanently and is
  // asserted separately from the seam set above.
  const NULL_READS = ["name"];
  /** Known impure reads pinned until their batch: an entry here must still
   *  report a problem (stale check), and the set is exact. */
  const KNOWN_IMPARITIES: Record<string, string> = {
    icon: "glyphColorOf takes two arguments; the effective read lands in batch 2",
  };

  /** G1: every row names a read, and the seam/null sets are the exact baseline. */
  const baseProblems = (
    list: { dim: string; read: ReadRow | undefined }[],
  ): string[] => {
    const problems: string[] = [];
    for (const { dim, read } of list) {
      if (read === undefined) {
        problems.push(`${dim}: missing read`);
        continue;
      }
      if (read.module === null) {
        if (!NULL_READS.includes(dim)) {
          problems.push(`${dim}: unexpected null read`);
        }
        if ((read.reason ?? "").trim().length < 20) {
          problems.push(`${dim}: null read without a reason`);
        }
      } else if (SEAMS[dim] !== read.functionName) {
        problems.push(`${dim}: unexpected seam ${read.module}/${read.functionName}`);
      }
    }
    for (const dim of Object.keys(SEAMS)) {
      if (!list.some(entry => entry.dim === dim && entry.read?.module != null)) {
        problems.push(`${dim}: missing seam`);
      }
    }
    for (const dim of NULL_READS) {
      if (!list.some(entry => entry.dim === dim && entry.read?.module === null)) {
        problems.push(`${dim}: missing null read`);
      }
    }
    return problems;
  };

  /** The top-level parameter list of one exported function, or null. */
  const paramList = (source: string, fn: string): string | null => {
    const match = new RegExp(`(?:const|function)\\s+${fn}\\s*[=(]`).exec(source);
    if (!match) return null;
    const start = source.indexOf("(", match.index);
    let depth = 0;
    for (let i = start; i < source.length; i += 1) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")") {
        depth -= 1;
        if (depth === 0) return source.slice(start + 1, i);
      }
    }
    return null;
  };

  /** G2: a registered read is a pure, single-argument read - never a write merge. */
  const writerProblems = (source: string, fn: string): string[] => {
    const params = paramList(source, fn);
    if (params === null) return [`${fn}: not found`];
    const problems: string[] = [];
    const top: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < params.length; i += 1) {
      const ch = params[i];
      if ("([{<".includes(ch)) depth += 1;
      else if (")]}>".includes(ch)) depth -= 1;
      else if (ch === "," && depth === 0) {
        top.push(params.slice(start, i));
        start = i + 1;
      }
    }
    top.push(params.slice(start));
    const parameterNames = top.map(part => part.trim()).filter(Boolean);
    if (parameterNames.length !== 1) {
      problems.push(`${fn}: expected one parameter, found ${parameterNames.length}`);
    }
    const name = parameterNames[0]?.split(/[:?]/)[0]?.trim() ?? "";
    if (/patch|base|next/i.test(name)) {
      problems.push(`${fn}: parameter ${name} is a write-merge shape`);
    }
    if (
      /import[^;]*\bgetIntent\b/.test(source) ||
      /import[^;]*from\s+["']#control\//.test(source)
    ) {
      problems.push(`${fn}: module reads panel state`);
    }
    return problems;
  };

  it("pins the exact read baseline (G1)", () => {
    expect(baseProblems(rows())).toEqual([]);
  });

  it("turns RED on a missing read row (G1)", () => {
    expect(baseProblems(rows().filter(entry => entry.dim !== "opacity"))).toContain(
      "opacity: missing seam",
    );
  });

  it("turns RED on a null-read drift (G1)", () => {
    const drifted = rows().map(entry =>
      entry.dim === "fill" ? { dim: entry.dim, read: undefined } : entry,
    );
    expect(baseProblems(drifted)).toContain("fill: missing read");
  });

  it("turns RED on an unexpected null read (G1)", () => {
    // opacity has a live seam: recording it as null must not slip in as a
    // burn-down row, or the baseline would grow one reason at a time.
    const drifted = rows().map(entry =>
      entry.dim === "opacity"
        ? {
            dim: entry.dim,
            read: { module: null, reason: "injected null read for the RED" },
          }
        : entry,
    );
    expect(baseProblems(drifted)).toContain("opacity: unexpected null read");
  });

  it("keeps every non-null read a pure single-argument read (G2)", () => {
    const dir = resolve(process.cwd(), "foliplus/js/core/layer/resolve/dimension");
    for (const { dim, read } of rows()) {
      if (read?.module === null || read?.module === undefined) continue;
      const source = readFileSync(resolve(dir, `${read.module}.ts`), "utf8");
      const problems = writerProblems(source, read.functionName!);
      if (KNOWN_IMPARITIES[dim]) {
        expect(problems, `stale exception ${dim}`).not.toEqual([]);
      } else {
        expect(problems, dim).toEqual([]);
      }
    }
  });

  it("turns RED on a writer registered as a read (G2)", () => {
    const writer = "const borderPatch = (base: V, patch: P) => ({ changed: true });";
    expect(writerProblems(writer, "borderPatch")).toContain(
      "borderPatch: expected one parameter, found 2",
    );
  });
});

describe("intentKeysOf is the R3 projection of the declared intents", () => {
  it("projects exactly the declared provenance intents, key by key", () => {
    const dimensions = DIMENSION_REGISTRY.filter(dimension =>
      dimension.intent.some(intent => intent.provenance),
    );
    expect(dimensions.length).toBeGreaterThan(0);
    for (const dimension of dimensions) {
      const declared = dimension.intent
        .filter(intent => intent.provenance)
        .map(intent => intent.key);
      const projected = [...intentKeysOf(dimension.key)];
      expect(projected, dimension.key).toEqual(declared);
    }
  });

  it("leaves a dimension without provenance intents with no override slots", () => {
    const bare = DIMENSION_REGISTRY.filter(dimension =>
      dimension.intent.every(intent => !intent.provenance),
    );
    for (const dimension of bare) expect(intentKeysOf(dimension.key)).toEqual([]);
  });

  it("returns [] for an unknown key instead of throwing", () => {
    expect(intentKeysOf("not-a-dimension")).toEqual([]);
  });
});

describe("public style patch contract", () => {
  const QTYPE = "foliplus/js/core/layer/query/type.ts";
  const MTYPE = "foliplus/js/core/layer/model/type.ts";
  const qtype = readFileSync(resolve(ROOT, QTYPE), "utf8");
  // LayerStylePatch moved to the model tier (the record's shape fact); the
  // LayerApi interface stays in query/type.ts.
  const mtype = readFileSync(resolve(ROOT, MTYPE), "utf8");
  const patchKeys = layerStylePatchKeys(mtype);
  const apiStyleMembers = layerApiStyleMembers(qtype);
  const rows = DIMENSION_REGISTRY as ReadonlyArray<{
    key: string;
    publicPatch?: string;
  }>;

  const domainProblems = (
    keys: readonly string[],
    registry: ReadonlyMap<string, string>,
    members: readonly string[],
    declaredRows: typeof rows,
  ): string[] => {
    const hits: string[] = [];
    if (keys.length === 0) hits.push("anti-vacuous: no LayerStylePatch domain");
    const registryKeys = [...registry.keys()].sort();
    if ([...keys].sort().join() !== registryKeys.join()) {
      hits.push(`LayerStylePatch domains [${keys}] != registry [${registryKeys}]`);
    }
    const declared = declaredRows
      .map(row => row.publicPatch)
      .filter((key): key is string => key !== undefined);
    if (new Set(declared).size !== declared.length) {
      hits.push("duplicate publicPatch row");
    }
    const dims = new Set<unknown>(Object.values(DIM));
    for (const [domain, dim] of registry) {
      if (!dims.has(dim)) hits.push(`${domain}: owner ${dim} is not a DIM member`);
    }
    const styleMembers = members.filter(looksStyleMember).sort();
    if (styleMembers.join() !== STYLE_SURFACE.join()) {
      hits.push(`style surface must be getStyle+setStyle, got [${styleMembers}]`);
    }
    for (const retired of ["setLabel", "setBorder"]) {
      if (members.includes(retired)) {
        hits.push(`${retired}: retired public style setter is back`);
      }
    }
    return hits;
  };

  it("has one patch domain per registry row and one style read/write pair", () => {
    expect(patchKeys.length).toBeGreaterThan(0);
    expect(apiStyleMembers.length).toBeGreaterThan(0);
    expect(
      domainProblems(patchKeys, PUBLIC_STYLE_PATCH, apiStyleMembers, rows),
    ).toEqual([]);
  });

  it("turns RED on a missing, ghost or unowned domain", () => {
    expect(
      domainProblems(["label"], PUBLIC_STYLE_PATCH, apiStyleMembers, rows),
    ).toContain("LayerStylePatch domains [label] != registry [border,label]");
    expect(
      domainProblems(
        ["label", "border", "ghost"],
        PUBLIC_STYLE_PATCH,
        apiStyleMembers,
        rows,
      ),
    ).toContain(
      "LayerStylePatch domains [label,border,ghost] != registry [border,label]",
    );
    expect(
      domainProblems(
        patchKeys,
        new Map([
          ["label", "ghost"],
          ["border", "border"],
        ]),
        apiStyleMembers,
        rows,
      ).some(problem => /is not a DIM member/.test(problem)),
    ).toBe(true);
  });

  it("turns RED on a duplicated registry domain", () => {
    expect(
      domainProblems(patchKeys, PUBLIC_STYLE_PATCH, apiStyleMembers, [
        ...rows,
        { key: DIM.FILL, publicPatch: "label" },
      ]),
    ).toContain("duplicate publicPatch row");
  });

  it("turns RED when setLabel / setBorder come back", () => {
    expect(
      domainProblems(
        patchKeys,
        PUBLIC_STYLE_PATCH,
        [...apiStyleMembers, "setLabel", "setBorder"],
        rows,
      ),
    ).toContain("setLabel: retired public style setter is back");
  });

  it("turns RED on a future style setter with a non-style name", () => {
    expect(
      domainProblems(
        patchKeys,
        PUBLIC_STYLE_PATCH,
        [...apiStyleMembers, "setFill"],
        rows,
      ),
    ).toContain(
      "style surface must be getStyle+setStyle, got [getStyle,setFill,setStyle]",
    );
  });

  it("keeps the domain union closed at compile time", () => {
    const real: StylePatchDomain = DIM.LABEL;
    expect(PUBLIC_STYLE_PATCH.has(real)).toBe(true);
    // @ts-expect-error - "fill" is not a LayerStylePatch domain
    const ghost: StylePatchDomain = "fill";
    expect(ghost).toBe("fill");
  });
});
