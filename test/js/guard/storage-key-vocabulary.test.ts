import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { identityOf } from "#core/lifecycle/index.js";

// Storage-key suffix vocabulary guard. Each persisted record names its suffix
// through a local `STORAGE_SUFFIX` constant in its own module — never a bare
// string literal at a scopedStorageKey call site (a typo would silently create
// a second record). The values are pinned to the historical literals so stored
// records never move, and the guard keeps the vocabulary a closed set.
//
// Known limits of the literal scans (documented, not silently assumed):
// - findBareSuffixCalls only matches a double-quoted suffix literal at the call
//   site; single quotes, a template string or concatenation escape it.
// - localSuffixesIn collects the sanctioned spellings (`const
//   STORAGE_SUFFIX = "..." as const;` and a control's `identityOf("stem")`
//   when that module reads `IDENTITY.storageSuffix`); another form is
//   invisible to the closed-set union check.
// These limits narrow discovery, not the value pin: a collected suffix that
// leaves the historical set still fails, and no module may reclaim a forbidden
// pre-aggregation suffix.

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

// The historical suffix literals. Every module-local STORAGE_SUFFIX must equal
// one of these, and the union of all module values must be exactly this set.
const HISTORICAL_SUFFIXES = [
  "export_rect",
  "heatmap",
  "layer_doc",
  "measure",
  "search",
];

/** Find a scopedStorageKey call whose suffix arg is a bare string literal. */
const findBareSuffixCalls = (src: string): { line: number; suffix: string }[] => {
  const out: { line: number; suffix: string }[] = [];
  const re = /scopedStorageKey\s*\(\s*[^,)]+\s*,\s*"([^"]+)"\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const line = src.slice(0, m.index).split("\n").length;
    out.push({ line, suffix: m[1] });
  }
  return out;
};

/** The module-local constant spelling. */
const LOCAL_SUFFIX_RE = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"\s*as\s*const\s*;/g;
/** A control's one identity stem; its fields derive from it. */
const IDENTITY_STEM_RE = /identityOf\("([^"]+)"\)/g;

/** Find local suffix declarations in one module's source.
 *
 *  A stem only names a persisted record when the module also reads the suffix
 *  it derives (`IDENTITY.storageSuffix`); every control declares a stem, but
 *  only the ones with a record own a key. */
const localSuffixesIn = (src: string): string[] => {
  const out: string[] = [];
  for (const m of src.matchAll(LOCAL_SUFFIX_RE)) {
    out.push(m[1]);
  }
  if (!/IDENTITY\.storageSuffix/.test(src)) return out;
  for (const m of src.matchAll(IDENTITY_STEM_RE)) {
    out.push(identityOf(m[1]).storageSuffix);
  }
  return out;
};

/** Collect every module-local STORAGE_SUFFIX constant value. */
const collectLocalSuffixes = (
  dir: string,
): { file: string; line: number; value: string }[] => {
  const out: { file: string; line: number; value: string }[] = [];
  for (const file of walkProductionTs(dir)) {
    const src = readFileSync(file, "utf-8");
    const rel = file.slice(dir.length).split(/[\\/]/).join("/");
    for (const value of localSuffixesIn(src)) {
      const at = src.indexOf(value);
      const line = at === -1 ? 0 : src.slice(0, at).split("\n").length;
      out.push({ file: rel, line, value });
    }
  }
  return out;
};

/** The one module allowed to spell the aggregated record's suffix literal. */
const LAYER_DOC_OWNER = "core/layer/model/layerDoc/record.ts";
const LAYER_DOC_LITERAL = '"layer_doc"';

/** Every file that spells the layer_doc literal, with its occurrence count.
 *  A second spelling (const KEY = "layer_doc", a template string or single
 *  quotes) is not a STORAGE_SUFFIX declaration, so the declaration scan above
 *  cannot see it; this scan is the backstop for the aggregated record's key. */
const layerDocLiteralSites = (
  sources: Iterable<{ file: string; src: string }>,
): { file: string; count: number }[] =>
  [...sources]
    .map(({ file, src }) => ({ file, count: src.split(LAYER_DOC_LITERAL).length - 1 }))
    .filter(site => site.count > 0);

describe("storage-key suffixes stay local to their module", () => {
  it("finds no bare suffix literal passed to scopedStorageKey", () => {
    // invariant-red: test:finds no bare suffix literal passed to scopedStorageKey
    const violations: string[] = [];
    for (const file of walkProductionTs(JS_ROOT)) {
      const src = readFileSync(file, "utf-8");
      const rel = file.slice(JS_ROOT.length).split(/[\\/]/).join("/");
      for (const hit of findBareSuffixCalls(src)) {
        violations.push(
          `${rel}:${hit.line}: scopedStorageKey(map, "${hit.suffix}") — use a local STORAGE_SUFFIX constant`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  it("pins the local constants to the historical set, pairwise distinct", () => {
    const local = collectLocalSuffixes(JS_ROOT);
    const values = local.map(l => l.value);
    // Pairwise distinct: no two modules may claim the same suffix.
    expect(new Set(values).size).toBe(values.length);
    // Each value must be one of the historical literals.
    for (const v of values) expect(HISTORICAL_SUFFIXES).toContain(v);
    // The union must be exactly the historical values (closed set).
    expect([...new Set(values)].sort()).toEqual([...HISTORICAL_SUFFIXES].sort());
    // Exactly as many modules as retained suffixes define one.
    expect(local.length).toBe(HISTORICAL_SUFFIXES.length);
  });

  it("rejects a synthetic unsanctioned suffix (RED proof)", () => {
    expect(localSuffixesIn('const STORAGE_SUFFIX = "ghost_suffix" as const;')).toEqual([
      "ghost_suffix",
    ]);
    expect(HISTORICAL_SUFFIXES).not.toContain("ghost_suffix");
    expect(localSuffixesIn('const STORAGE_SUFFIX = "layer_doc" as const;')).toEqual([
      "layer_doc",
    ]);
    expect(HISTORICAL_SUFFIXES).toContain("layer_doc");
    // A stem declares a record only when the module reads its suffix.
    expect(
      localSuffixesIn(
        'const IDENTITY = identityOf("ghost");\nconst k = IDENTITY.storageSuffix;',
      ),
    ).toEqual(["ghost"]);
    expect(localSuffixesIn('const IDENTITY = identityOf("ghost");')).toEqual([]);
    expect(HISTORICAL_SUFFIXES).not.toContain("ghost");
  });

  it("rejects a synthetic bare suffix call (RED proof)", () => {
    const src = 'const k = scopedStorageKey(map, "export_rect");';
    const hits = findBareSuffixCalls(src);
    expect(hits).toHaveLength(1);
    expect(hits[0].suffix).toBe("export_rect");
    expect(
      findBareSuffixCalls("const k = scopedStorageKey(map, STORAGE_SUFFIX);"),
    ).toHaveLength(0);
  });

  it("spells the layer_doc literal only in its owner module", () => {
    const sources = [...walkProductionTs(JS_ROOT)].map(file => ({
      file: file.slice(JS_ROOT.length).split(/[\\/]/).join("/"),
      src: readFileSync(file, "utf-8"),
    }));
    expect(sources.length, "the production walk must not be empty").toBeGreaterThan(
      300,
    );
    // Count-exact allowlist: the owner may spell it, and nothing else may.
    expect(layerDocLiteralSites(sources)).toEqual([
      { file: `/${LAYER_DOC_OWNER}`, count: 1 },
    ]);
    // RED control: a second spelling outside the owner is caught even though
    // it is not a STORAGE_SUFFIX declaration.
    expect(
      layerDocLiteralSites([
        { file: "owner.ts", src: 'const STORAGE_SUFFIX = "layer_doc" as const;' },
        { file: "other.ts", src: 'const KEY = "layer_doc";' },
      ]),
    ).toEqual([
      { file: "owner.ts", count: 1 },
      { file: "other.ts", count: 1 },
    ]);
  });
});

// ── Persisted domain / path vocabulary ────────────────────────────────
// A record domain name and a LayerDoc slice field are stored shape: each is
// declared once as an owner-local `as const` table and every codec, path table
// and projection reads it from there. These pins freeze the values (a stored
// record must never move) and the bare-literal scan keeps a second spelling
// out of a registration call site.

/** Owner tables: module -> table -> the exact stored values it declares. */
const VOCABULARY_TABLES: { file: string; table: string; values: string[] }[] = [
  {
    file: "core/layer/model/layerDoc/record.ts",
    table: "LAYER_DOC_DOMAIN",
    values: ["order", "intent", "ui"],
  },
  {
    file: "core/layer/model/layerDoc/intent.ts",
    table: "INTENT_FIELD",
    values: ["layers", "renamedNames", "filter"],
  },
  {
    file: "control/LayerControl/persistence/controlState.ts",
    table: "UI_FIELD",
    values: ["foldedRoles", "foldedFolders", "panelOpen"],
  },
];

/** One-domain records: `const NAME = "value" as const;` in the owner module. */
const DOMAIN_CONSTANTS: { file: string; name: string; value: string }[] = [
  {
    file: "control/ExportControl/persistence.ts",
    name: "BOUNDS_DOMAIN",
    value: "data",
  },
  {
    file: "control/HeatmapControl/manager/persistence.ts",
    name: "HEATMAP_DOMAIN",
    value: "data",
  },
  { file: "control/MeasureControl/record.ts", name: "MEASURE_DOMAIN", value: "items" },
  { file: "control/SearchControl/record.ts", name: "SEARCH_DOMAIN", value: "entries" },
];

/** The string values of one `const NAME = { KEY: "value", ... } as const`. */
const tableValuesIn = (src: string, table: string): string[] => {
  const block = new RegExp(
    `const ${table}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const;`,
  ).exec(src)?.[1];
  return block === undefined
    ? []
    : [...block.matchAll(/:\s*"([^"]+)"/g)].map(m => m[1]!);
};

/** The value of one `const NAME = "value" as const;`. */
const constValueIn = (src: string, name: string): string | undefined =>
  new RegExp(`const ${name}\\s*=\\s*"([^"]+)"\\s*as const;`).exec(src)?.[1];

/** Bare domain names at a registration call site (a literal instead of a
 *  table member). */
const bareDomainCallsIn = (src: string): string[] =>
  [...src.matchAll(/\.domain\s*\(\s*"([^"]+)"/g)].map(m => m[1]!);

describe("persisted domain and slice vocabulary stay single-sourced", () => {
  it("pins every owner table to the stored values", () => {
    for (const { file, table, values } of VOCABULARY_TABLES) {
      const src = readFileSync(resolve(JS_ROOT, file), "utf-8");
      const found = tableValuesIn(src, table);
      // Stale pin proof: the table must really be there, not silently empty.
      expect(found, `${file} must declare ${table}`).not.toEqual([]);
      expect([...found].sort(), `${file}: ${table}`).toEqual([...values].sort());
    }
    for (const { file, name, value } of DOMAIN_CONSTANTS) {
      const src = readFileSync(resolve(JS_ROOT, file), "utf-8");
      expect(constValueIn(src, name), `${file}: ${name}`).toBe(value);
    }
  });

  it("finds no bare domain name at a registration call site", () => {
    const violations: string[] = [];
    for (const file of walkProductionTs(JS_ROOT)) {
      const src = readFileSync(file, "utf-8");
      const rel = file.slice(JS_ROOT.length).split(/[\\/]/).join("/");
      for (const name of bareDomainCallsIn(src)) {
        violations.push(`${rel}: .domain("${name}")`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("rejects a synthetic bare domain and a drifted table (RED proof)", () => {
    expect(bareDomainCallsIn('record.domain("intent", codec)')).toEqual(["intent"]);
    expect(bareDomainCallsIn("record.domain(LAYER_DOC_DOMAIN.INTENT, codec)")).toEqual(
      [],
    );
    expect(tableValuesIn('const T = { A: "a" } as const;', "T")).toEqual(["a"]);
    expect(tableValuesIn('const T = { A: "b" } as const;', "T")).not.toEqual(["a"]);
    expect(constValueIn('const D = "items" as const;', "D")).toBe("items");
  });
});
