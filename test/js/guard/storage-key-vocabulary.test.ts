import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Storage-key suffix vocabulary guard. Each persisted record names its suffix
// through a local `STORAGE_SUFFIX` constant in its own module — never a bare
// string literal at a scopedStorageKey call site (a typo would silently create
// a second record). The values are pinned to the historical literals so stored
// records never move, and the guard keeps the vocabulary a closed set.
//
// Known limits of the literal scans (documented, not silently assumed):
// - findBareSuffixCalls only matches a double-quoted suffix literal at the call
//   site; single quotes, a template string or concatenation escape it.
// - localSuffixesIn only collects the exact `const STORAGE_SUFFIX = "..." as
//   const;` spelling; another form is invisible to the closed-set union check.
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

// Pre-aggregation layer suffixes: the single layer_doc record replaced them,
// and no module may reclaim one (the closed-set check above enforces this,
// the explicit list documents the intent for the B2 guard hand-off).
const FORBIDDEN_SUFFIXES = [
  "layer_order",
  "layer_layout",
  "layer_state",
  "control_state",
  "fold_state",
  "filter_store",
] as const;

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

/** Find local suffix declarations in one module's source. */
const localSuffixesIn = (src: string): string[] => {
  const out: string[] = [];
  const re = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"\s*as\s*const\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
};

/** Collect every module-local STORAGE_SUFFIX constant value. */
const collectLocalSuffixes = (
  dir: string,
): { file: string; line: number; value: string }[] => {
  const out: { file: string; line: number; value: string }[] = [];
  const re = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"\s*as\s*const\s*;/g;
  for (const file of walkProductionTs(dir)) {
    const src = readFileSync(file, "utf-8");
    const rel = file.slice(dir.length).split(/[\\/]/).join("/");
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const line = src.slice(0, m.index).split("\n").length;
      out.push({ file: rel, line, value: m[1] });
    }
  }
  return out;
};

/** The one module allowed to spell the aggregated record's suffix literal. */
const LAYER_DOC_OWNER = "core/layer/model/layerDoc.ts";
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
    // Pre-aggregation layer suffixes may never be reclaimed by any module.
    for (const forbidden of FORBIDDEN_SUFFIXES) {
      expect(HISTORICAL_SUFFIXES).not.toContain(forbidden);
      expect(values).not.toContain(forbidden);
    }
  });

  it("rejects a synthetic unsanctioned suffix (RED proof)", () => {
    expect(
      localSuffixesIn('const STORAGE_SUFFIX = "control_state_typo" as const;'),
    ).toEqual(["control_state_typo"]);
    expect(HISTORICAL_SUFFIXES).not.toContain("control_state_typo");
    expect(localSuffixesIn('const STORAGE_SUFFIX = "layer_doc" as const;')).toEqual([
      "layer_doc",
    ]);
    expect(HISTORICAL_SUFFIXES).toContain("layer_doc");
  });

  it("rejects a synthetic pre-aggregation suffix (RED proof)", () => {
    for (const suffix of FORBIDDEN_SUFFIXES) {
      expect(localSuffixesIn(`const STORAGE_SUFFIX = "${suffix}" as const;`)).toEqual([
        suffix,
      ]);
      expect(HISTORICAL_SUFFIXES).not.toContain(suffix);
    }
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

  it("pins the legacy suffix list to the forbidden set and keeps it delete-only", () => {
    const owner = resolve(REPO_ROOT, "foliplus/js/core/layer/model/layerDoc.ts");
    const lines = readFileSync(owner, "utf-8").split("\n");
    const uses = lines
      .map((text, i) => ({ text: text.trim(), line: i + 1 }))
      .filter(l => l.text.includes("LEGACY_SUFFIXES"));
    // Exactly one declaration and one removal loop: no third use can read a key.
    expect(uses.map(u => u.text)).toEqual([
      expect.stringContaining("const LEGACY_SUFFIXES = ["),
      "for (const suffix of LEGACY_SUFFIXES) {",
    ]);
    // The declaration may wrap (prettier); read it through its closing bracket.
    const declEnd = lines.findIndex(
      (text, i) => i >= uses[0].line - 1 && text.includes("] as const;"),
    );
    const declared = [
      ...lines
        .slice(uses[0].line - 1, declEnd + 1)
        .join("\n")
        .matchAll(/"([^"]+)"/g),
    ].map(m => m[1]);
    expect(declared.sort()).toEqual([...FORBIDDEN_SUFFIXES].sort());
    // Delete-only: the loop removes the key and never reads it.
    const body = lines.slice(uses[1].line - 1, uses[1].line + 8).join("\n");
    expect(body).toContain("removeRecord(");
    expect(body).not.toMatch(/getItem|readRecord|loadRecord/);
  });
});
