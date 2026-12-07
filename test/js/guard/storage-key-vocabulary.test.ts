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
const FORBIDDEN_SUFFIXES = ["layer_order", "layer_state", "control_state"] as const;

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

describe("storage-key suffixes stay local to their module", () => {
  it("finds no bare suffix literal passed to scopedStorageKey", () => {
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
});
