// test/js/guard/config-contract-keys — the CONFIG value keys keep one spelling.
//
// The CONFIG payload is the only surface both languages own. Its keys are split
// by class, and each class has exactly one spelling (`wire_key` is the single
// mapping between the two):
//
//   * top-level wire keys (borderColor, panelOpen, zoomRange on the config
//     object itself) are camelCase — Python emits them and the TS Config<Name>
//     interfaces read them. `script/check/config_key_style.py` enforces that
//     class.
//   * value / shape keys (data[].zoom_range, fill_author.per_feature,
//     provider_config.base_url, provider_config.throttle_ms) are NOT wire names
//     and keep the snake_case the shape grammar declares. This guard enforces
//     that class.
//
// This guard is the value-key half. It states both spellings per concept
// instead of scanning for one pattern:
//
//   value key        TS internal name   where TS keeps the internal name
//   zoom_range       zoomRange          LayerInfo.zoomRange, INTENT.ZOOM_RANGE
//   fill_author      fillAuthor         LayerInfo.fillAuthor
//   per_feature      perFeature         FillAuthor.perFeature
//   base_url         baseUrl            CONF-only (CustomProvider payload)
//   throttle_ms      throttleMs         GeocodeProvider.throttleMs
//
// Two failure modes remain, both of the pre-#1341 drift class that a cast hides
// from tsc:
//
//   1. a camelCase read of a VALUE key off a value-shaped receiver
//      (`row.zoomRange`, `row.fillAuthor`). The generated schema declares the
//      snake key, so such a read only compiles through a cast.
//   2. a snake read outside the seam set. The value key crosses the language
//      boundary in a handful of files; a new one is a new seam and must be
//      added here deliberately, not discovered at runtime.
//
// The TS internal name staying camelCase is also load-bearing: persisted
// user-state records (`overrides: ["zoomRange"]`), the public
// `INTENT.ZOOM_RANGE` vocabulary, and the Leaflet adapter name.
//
// The value keys are read from the generated `foliplus/js/config-schema.ts`,
// so a schema rename updates the guard's subject instead of silently passing.
import { stripComments, walkFiles } from "./kit/sourceScan.js";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const SCHEMA_FILE = "foliplus/js/config-schema.ts";
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

/** One renamed concept: its CONF value-key spelling, its TS spelling, and the
 *  TS owners that must keep the camelCase name alive. */
type ContractVocabulary = {
  key: string;
  internal: string;
  /** Files allowed to read the snake value key, with the reason it is a seam. */
  seams: string[];
  /** Files that declare/own the camelCase internal name. */
  internalOwners: string[];
};

const CONTRACT_VOCABULARY: ContractVocabulary[] = [
  {
    key: "zoom_range",
    internal: "zoomRange",
    // After wire_key the top-level CONF read (config.zoomRange) is camelCase in
    // Heatmap/Measure; only the data[] VALUE read (row.zoom_range) stays snake,
    // in LayerControl.
    seams: ["control/LayerControl/index.ts"],
    internalOwners: ["core/layer/model/layer.ts", "core/layer/intent.ts"],
  },
  {
    key: "fill_author",
    internal: "fillAuthor",
    seams: ["control/LayerControl/index.ts"],
    internalOwners: ["core/layer/model/layer.ts"],
  },
  {
    key: "per_feature",
    internal: "perFeature",
    seams: ["control/LayerControl/index.ts"],
    internalOwners: ["core/layer/model/layer.ts"],
  },
  {
    key: "base_url",
    internal: "baseUrl",
    // providerFromConfig moved: its base_url read moved with it into a dedicated
    // module, so this is a relocated seam, not a relaxed guard.
    seams: ["core/geocode/registry.ts", "core/geocode/providerConfig.ts"],
    internalOwners: [],
  },
  {
    key: "throttle_ms",
    internal: "throttleMs",
    // providerFromConfig moved: its throttle_ms read moved with it, so this is
    // a relocated seam, not a relaxed guard.
    seams: ["core/geocode/registry.ts", "core/geocode/providerConfig.ts"],
    internalOwners: ["core/geocode/type.ts"],
  },
];

/** The value-shaped receivers a value key may be read from. Top-level CONF
 *  receivers (config/CONF) are deliberately absent: after wire_key those are
 *  camelCase reads, which is the contract — the drift risk this guard blocks is
 *  a VALUE key read camelCase off a row/dataRow, where the schema still
 *  declares snake_case. */
const VALUE_RECEIVERS = "row|dataRow";

/** Read a repo-relative file, once per run. */
const rawCache = new Map<string, string>();
const read = (rel: string) => {
  let src = rawCache.get(rel);
  if (src === undefined) {
    src = readFileSync(resolve(REPO_ROOT, rel), "utf8");
    rawCache.set(rel, src);
  }
  return src;
};

/** Comment-stripped source per file, once per run: every scan below used to
 *  re-read and re-strip the whole 318-file tree (five contract keys × two
 *  scans), which is what pushed the seam test past the 10 s ceiling under
 *  coverage. */
const strippedCache = new Map<string, string>();
const strippedOf = (rel: string): string => {
  let src = strippedCache.get(rel);
  if (src === undefined) {
    src = stripComments(read(rel));
    strippedCache.set(rel, src);
  }
  return src;
};

let jsFileListCache: string[] | null = null;
const jsFileList = (): string[] => (jsFileListCache ??= jsFiles());

/** Drop TS comments, keeping newlines so line numbers stay meaningful. */

/** Every `foliplus/js` TS file as repo- relative paths. */
const jsFiles = (): string[] =>
  [...walkFiles(JS_ROOT, { extensions: [".ts"] })]
    .map(full => relative(REPO_ROOT, full).replace(/\\/g, "/"))
    .sort();

/** Property keys declared in the generated schema module. */
const schemaKeys = (src: string): string[] => {
  const keys: string[] = [];
  for (const match of stripComments(src).matchAll(
    /(?:^|[;{])\s*([A-Za-z_$][\w$]*)\??\s*:/gm,
  )) {
    if (!keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
};

/** `zoom_range` → `zoomRange`; the mapping the rename table promises. */
const camelOf = (key: string): string =>
  key.replace(/_([a-z0-9])/g, (_all, ch: string) => ch.toUpperCase());

/** camelCase reads of a value key in already comment-stripped source. */
const findCamelConfReadsStripped = (src: string, key: string): string[] => {
  const camel = camelOf(key);
  // Prefilter before the regex: a hit needs the camelCase spelling to exist.
  if (!src.includes(camel)) return [];
  const pattern = new RegExp(`\\b(?:${VALUE_RECEIVERS})\\.${camel}\\b`, "g");
  return [...src.matchAll(pattern)].map(m => m[0]);
};

/** camelCase reads of a value key off a value-shaped receiver. */
const findCamelConfReads = (src: string, key: string): string[] =>
  findCamelConfReadsStripped(stripComments(src), key);

/** Files in the tree that read `.key` in code (comments do not count). */
const snakeReaders = (key: string): string[] =>
  jsFileList()
    .map(rel => ({ rel, src: strippedOf(rel) }))
    .filter(
      ({ src }) => src.includes(`.${key}`) && new RegExp(`\\.${key}\\b`).test(src),
    )
    .map(({ rel }) => rel.replace(/^foliplus[\\/]js[\\/]/, ""));

describe("CONFIG contract keys — one spelling per side", () => {
  it("derives its subject from the generated schema and keeps the rename table honest", () => {
    const keys = schemaKeys(read(SCHEMA_FILE));
    for (const { key, internal } of CONTRACT_VOCABULARY) {
      expect(keys, `contract key ${key} is not declared in ${SCHEMA_FILE}`).toContain(
        key,
      );
      expect(internal, `${key} → ${internal} is not the camelCase spelling`).toBe(
        camelOf(key),
      );
    }
  });

  it("never reads a value key off a value receiver in camelCase", () => {
    const violations: string[] = [];
    for (const { key } of CONTRACT_VOCABULARY) {
      for (const rel of jsFileList()) {
        for (const hit of findCamelConfReadsStripped(strippedOf(rel), key)) {
          violations.push(`${rel.split(/[\\/]/).join("/")}: ${hit}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("reads each snake contract key only at its declared seams", () => {
    for (const { key, seams } of CONTRACT_VOCABULARY) {
      const actual = snakeReaders(key);
      const missing = actual.filter(rel => !seams.includes(rel));
      const stale = seams.filter(rel => !actual.includes(rel));
      expect(missing, `${key} is read outside its declared seam files`).toEqual([]);
      expect(stale, `${key} seam list names files that no longer read it`).toEqual([]);
    }
  });

  it("keeps the camelCase internal name alive where TypeScript owns it", () => {
    for (const { key, internal, internalOwners } of CONTRACT_VOCABULARY) {
      for (const rel of internalOwners) {
        expect(
          existsSync(resolve(REPO_ROOT, "foliplus", "js", rel)),
          `${rel} is missing`,
        ).toBe(true);
        expect(
          stripComments(read(`foliplus/js/${rel}`)),
          `${rel} no longer carries the internal name ${internal} (renamed to ${key}?)`,
        ).toContain(internal);
      }
    }
  });

  it("keeps the Leaflet adapter file and the INTENT vocabulary camelCase", () => {
    expect(existsSync(resolve(JS_ROOT, "core", "leaflet", "zoomRange.ts"))).toBe(true);
    expect(stripComments(read("foliplus/js/core/layer/intent.ts"))).toContain(
      'ZOOM_RANGE: "zoomRange"',
    );
  });
});

describe("CONFIG contract keys — guard teeth", () => {
  it("flags a camelCase read of a value key off a value receiver", () => {
    expect(findCamelConfReads("row.zoomRange ? 1 : 0", "zoom_range")).toEqual([
      "row.zoomRange",
    ]);
    expect(findCamelConfReads("row.fillAuthor ? 1 : 0", "fill_author")).toEqual([
      "row.fillAuthor",
    ]);
  });

  it("does not flag a top-level camelCase read (that is the contract now)", () => {
    // After wire_key the top-level CONF read is camelCase; it is not a value
    // key, so the value-key guard must not flag it.
    expect(findCamelConfReads("const v = CONF.zoomRange;", "zoom_range")).toEqual([]);
    expect(findCamelConfReads("this.config.zoomRange", "zoom_range")).toEqual([]);
  });

  it("does not flag the camelCase internal name on a TS-owned receiver", () => {
    expect(findCamelConfReads("layerInfo.zoomRange", "zoom_range")).toEqual([]);
    expect(findCamelConfReads("map.foliplus.zoomRange", "zoom_range")).toEqual([]);
  });

  it("ignores comments and picks camelOf apart", () => {
    expect(findCamelConfReads("// CONF.zoomRange", "zoom_range")).toEqual([]);
    expect(camelOf("zoom_range")).toBe("zoomRange");
    expect(camelOf("per_feature")).toBe("perFeature");
    expect(camelOf("throttle_ms")).toBe("throttleMs");
  });

  it("reads property keys out of the generated shapes", () => {
    const keys = schemaKeys("type X = {\n  zoom_range?: { min: number };\n};\n");
    expect(keys).toContain("zoom_range");
    expect(keys).toContain("min");
  });
});
