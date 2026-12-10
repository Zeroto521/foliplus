// test/js/guard/dimension-registry — one table owns what a dimension is.
//
// DIMENSION_REGISTRY (core/layer/command/dimensionRegistry.ts) is the single source
// for dimension keys, intent keys and their live/parse rules.
// LIVE, STYLE_KEYS, PARSE_OVERRIDE and OVERRIDE_VALUES are derived from it; the
// control-side STYLE_DIM_TABLE and the runtime LayerDimension registry must
// agree with it. This guard pins the derived projections, the persisted
// override order (observable in storage), the table's key set, and the fact
// that no second hand-written table reappears elsewhere.
import { walkFiles, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DIM,
  DIMENSION_REGISTRY,
  INTENT,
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

/** The persisted override order is observable: parseLayerState pushes keys in
 *  this order, so a reorder changes the stored array. Pin the historical order
 *  (visible first, then fill, border, opacity, zoomRange, size, icon family). */
const PERSISTED_ORDER = [
  "visible",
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

describe("dimension registry table", () => {
  it("has one row per DIM key plus the non-panel dimensions", () => {
    const keys = tableKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter(key => key !== "visible" && key !== "name").sort()).toEqual(
      Object.values(DIM).sort(),
    );
    expect(keys.filter(key => key === "visible")).toHaveLength(1);
    expect(keys.filter(key => key === "name")).toHaveLength(1);
    expect(keys).toHaveLength(11);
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

type IntentRow = { key: string; intent: readonly { key: string }[] };
type DimensionDescriptor = { key: string; intentKeys?: readonly string[] };

/** Every disagreement between the registry rows and the panel descriptors:
 *  an intent key owned twice, a descriptor whose intentKeys differ from the
 *  rows that own its dimension, or a duplicated intentKeys entry. */
const intentMismatches = (
  rows: readonly IntentRow[],
  descriptors: ReadonlyMap<string, DimensionDescriptor>,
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
  }
  for (const [key, descriptor] of descriptors) {
    const expected = [...project(key)].sort();
    const actual = [...(descriptor.intentKeys ?? [])].sort();
    if (new Set(actual).size !== actual.length) {
      problems.push(`${key}: duplicate intentKeys`);
    }
    if (actual.join("|") !== expected.join("|")) {
      problems.push(`${key}: intentKeys [${actual}] != table [${expected}]`);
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
      if (key === "visible" || key === "name") continue;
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
    // End-to-end: the registered descriptor owns exactly the table's keys.
    expect([...(getDimension(DIM.OPACITY)?.intentKeys ?? [])]).toEqual([
      INTENT.OPACITY,
    ]);
    // Unknown keys are total by contract: dimensions are extensible at
    // runtime, so a probe before registration returns [] instead of throwing.
    // The price is that a misspelled DIM key is silent; callers stay literal.
    expect(intentKeysOf("not-a-registered-dimension")).toEqual([]);
  });

  it("keeps every dimension's intentKeys equal to the table projection", () => {
    const descriptors = new Map<string, DimensionDescriptor>(
      Object.values(DIM).map(key => [key, getDimension(key)!]),
    );
    expect(descriptors.size).toBe(Object.values(DIM).length);
    expect(intentMismatches(DIMENSION_REGISTRY, descriptors)).toEqual([]);
    for (const row of DIMENSION_REGISTRY) {
      const provenance = row.intent
        .filter(spec => spec.provenance)
        .map(spec => spec.key)
        .sort();
      expect([...intentKeysOf(row.key)].sort(), row.key).toEqual(provenance);
      for (const spec of row.intent) {
        expect(dimensionOfIntentKey(spec.key), spec.key).toBe(row.key);
      }
    }
  });

  it("catches a wrong non-opacity intentKeys set that the opacity-only check misses", () => {
    const descriptors = new Map<string, DimensionDescriptor>(
      Object.values(DIM).map(key => [key, getDimension(key)!]),
    );
    descriptors.set(DIM.SIZE, { ...descriptors.get(DIM.SIZE)!, intentKeys: [] });
    expect(
      intentMismatches(DIMENSION_REGISTRY, descriptors).some(problem =>
        problem.startsWith(DIM.SIZE),
      ),
    ).toBe(true);
    // The old assertion sampled OPACITY only, so it stays green under this injection.
    const opacityOnly = (map: ReadonlyMap<string, DimensionDescriptor>): string[] => {
      const row = DIMENSION_REGISTRY.find(candidate => candidate.key === DIM.OPACITY)!;
      const expected = row.intent.map(spec => spec.key).sort();
      const actual = [...(map.get(DIM.OPACITY)?.intentKeys ?? [])].sort();
      return actual.join("|") === expected.join("|") ? [] : [DIM.OPACITY];
    };
    expect(opacityOnly(descriptors)).toEqual([]);
  });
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
    symbol: "labelFromProvider",
    owner: `${DIMENSION_DIR}/label.ts`,
    consumer: STYLE_QUERY,
    reason: "style query merges the delegated label provider keys",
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

type Seam = { dim: string; module: string; fn: string };
const readSeams = (): Seam[] =>
  DIMENSION_REGISTRY.flatMap(dim =>
    "read" in dim ? [{ dim: dim.key, ...dim.read }] : [],
  );

/** Modules on disk that no dimension claims. */
const unclaimed = (modules: string[], seams: Seam[]): string[] =>
  modules.filter(module => !seams.some(seam => seam.module === module));

/** Seams whose function is not an export of the module they name. */
const unknownFns = (seams: Seam[], exportsOf: (module: string) => string[]): Seam[] =>
  seams.filter(seam => !exportsOf(seam.module).includes(seam.fn));

const exportsOfModule = (module: string): string[] =>
  exportedNames(readFileSync(resolve(ROOT, DIMENSION_DIR, `${module}.ts`), "utf8"));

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
    expect(unclaimed(modules, seams)).toEqual([]);
    expect(seams.map(seam => seam.module).sort()).toEqual(modules);
  });

  it("names a real export of its module", () => {
    expect(unknownFns(readSeams(), exportsOfModule)).toEqual([]);
  });

  it("turns RED on an unclaimed module and a ghost function", () => {
    const seams = readSeams();
    expect(unclaimed([...readModules(), "ghost"], seams)).toEqual(["ghost"]);
    expect(
      unknownFns(
        [...seams, { dim: "ghost", module: "opacity", fn: "ghostOf" }],
        exportsOfModule,
      ),
    ).toEqual([{ dim: "ghost", module: "opacity", fn: "ghostOf" }]);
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
