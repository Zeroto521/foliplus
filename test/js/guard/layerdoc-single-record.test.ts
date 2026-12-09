// test/js/guard/layerdoc-single-record — the aggregated LayerDoc record keeps
// one key, one timer and one debounce value. A second storage suffix, a second
// debounce construction or a production reader of a pre-aggregation key is a
// regression: the whole point of the aggregation is that one record owns the
// order/intent/ui domains.
//
// The pre-aggregation cleanup is the single exception: layerDoc.ts removes the
// old keys after the first successful write. It is allowlisted with a reason,
// and an allowlisted file must still hit (stale), so the exception cannot
// outlive the cleanup. Comments are stripped first: the migration is documented
// in prose in several modules and prose is not a reader.
import { walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const JS_ROOT = resolve(ROOT, "foliplus/js");
/** Paths in this file are relative to foliplus/js (the walked root). */
const LAYER_DOC = "core/layer/model/layerDoc.ts";
const SUFFIX = "layer_doc";
const LEGACY_SUFFIXES = ["layer_order", "layer_state", "control_state"] as const;

/** The one file allowed to name the pre-aggregation keys. */
const LEGACY_CLEANUP_ALLOWLIST: Record<string, string> = {
  [LAYER_DOC]:
    "the one-shot cleanup of the pre-aggregation keys after the first successful write (LEGACY_SUFFIXES)",
};
const MIN_REASON_LENGTH = 30;

/** Read one production module by its foliplus/js-relative path. */
const readJs = (rel: string): string => readFileSync(resolve(JS_ROOT, rel), "utf8");
const relative = (file: string): string =>
  file
    .slice(JS_ROOT.length)
    .replace(/^[\\/]/, "")
    .split(/[\\/]/)
    .join("/");

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    out.set(relative(file), readFileSync(file, "utf8"));
  }
  return out;
};

/** Every `const STORAGE_SUFFIX = "..." as const` declaration. */
const suffixDeclarations = (
  sources: Map<string, string>,
): { file: string; suffix: string }[] => {
  const out: { file: string; suffix: string }[] = [];
  for (const [file, src] of sources) {
    const re = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"\s*as\s*const/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(codeOnly(src))) !== null) out.push({ file, suffix: m[1] });
  }
  return out;
};

/** The one file that may spell the aggregated suffix literal. */
const SUFFIX_ALLOWLIST: Record<string, string> = {
  [LAYER_DOC]: "the aggregated record's suffix declaration",
};

/** Files spelling the layer_doc literal in code, whatever the declaration
 *  shape (const, object value, template string, single or double quotes). */
const suffixLiteralSites = (sources: Map<string, string>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [file, src] of sources) {
    const hits =
      codeOnly(src).match(/"layer_doc"|'layer_doc'|`layer_doc`/g)?.length ?? 0;
    if (hits > 0) out.set(file, hits);
  }
  return out;
};

/** Files naming a pre-aggregation key in code (comments stripped). */
const legacyKeyHits = (sources: Map<string, string>): Map<string, number> => {
  const hits = new Map<string, number>();
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    let count = 0;
    for (const suffix of LEGACY_SUFFIXES) {
      const re = new RegExp(`"${suffix}"`, "g");
      count += code.match(re)?.length ?? 0;
    }
    if (count > 0) hits.set(file, count);
  }
  return hits;
};

/** Debounce constructions in one module's source. */
const debounceSites = (src: string): number =>
  codeOnly(src).match(/\bdebounce\s*\(/g)?.length ?? 0;

/** `SAVE_DEBOUNCE_MS = <number>` declarations across production. */
const debounceValueDeclarations = (
  sources: Map<string, string>,
): { file: string; value: string }[] => {
  const out: { file: string; value: string }[] = [];
  for (const [file, src] of sources) {
    const re = /const SAVE_DEBOUNCE_MS\s*=\s*(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(codeOnly(src))) !== null) out.push({ file, value: m[1] });
  }
  return out;
};

describe("LayerDoc stays one record", () => {
  const sources = productionSources();

  it("scans the real production tree, not an empty walk", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(sources.has(LAYER_DOC)).toBe(true);
  });

  it("declares the layer_doc suffix exactly once, in layerDoc.ts", () => {
    const declarations = suffixDeclarations(sources).filter(d => d.suffix === SUFFIX);
    expect(declarations).toEqual([{ file: LAYER_DOC, suffix: SUFFIX }]);
  });

  it("spells the layer_doc literal only at the allowlisted owner", () => {
    const sites = suffixLiteralSites(sources);
    expect([...sites.keys()].sort()).toEqual(Object.keys(SUFFIX_ALLOWLIST).sort());
    for (const file of Object.keys(SUFFIX_ALLOWLIST)) {
      expect(sites.has(file), `stale allowlist entry: ${file}`).toBe(true);
    }
  });

  it("turns RED on a second layer_doc spelling in any shape", () => {
    const injected = new Map(sources);
    injected.set("core/layer/model/fake.ts", 'const KEY = "layer_doc";');
    expect([...suffixLiteralSites(injected).keys()]).toContain(
      "core/layer/model/fake.ts",
    );
  });

  it("names the pre-aggregation keys only at the allowlisted cleanup", () => {
    const hits = legacyKeyHits(sources);
    expect([...hits.keys()].sort()).toEqual(
      Object.keys(LEGACY_CLEANUP_ALLOWLIST).sort(),
    );
    for (const [file, reason] of Object.entries(LEGACY_CLEANUP_ALLOWLIST)) {
      expect(
        hits.has(file),
        `stale allowlist entry: ${file} no longer names a legacy key`,
      ).toBe(true);
      expect(reason.length).toBeGreaterThanOrEqual(MIN_REASON_LENGTH);
    }
  });

  it("builds the record's timer once and declares its value once", () => {
    expect(debounceSites(readJs(LAYER_DOC))).toBe(1);
    expect(debounceValueDeclarations(sources)).toEqual([
      { file: LAYER_DOC, value: "100" },
    ]);
  });

  it("turns RED on a second layer_doc suffix", () => {
    const injected = new Map(sources);
    injected.set(
      "core/layer/model/fake.ts",
      'const STORAGE_SUFFIX = "layer_doc" as const;',
    );
    expect(suffixDeclarations(injected).filter(d => d.suffix === SUFFIX)).toHaveLength(
      2,
    );
  });

  it("turns RED on a reader of a pre-aggregation key", () => {
    const injected = new Map(sources);
    injected.set(
      "core/layer/model/fake.ts",
      'const key = scopedStorageKey(map, "layer_state");',
    );
    expect([...legacyKeyHits(injected).keys()]).toContain("core/layer/model/fake.ts");
  });

  it("turns RED on a second debounce or a second debounce value", () => {
    expect(debounceSites(`${readJs(LAYER_DOC)}\nconst t = debounce(fn, 1);`)).toBe(2);
    const injected = new Map(sources);
    injected.set("control/LayerControl/fake.ts", "const SAVE_DEBOUNCE_MS = 50;");
    expect(debounceValueDeclarations(injected)).toHaveLength(2);
  });
});
