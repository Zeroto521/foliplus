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
const LEGACY_SUFFIXES = [
  "layer_order",
  "layer_layout",
  "layer_state",
  "control_state",
  "fold_state",
  "filter_store",
] as const;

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

/** Quote forms a legacy key can be written with, plus every two-literal
 *  concatenation of it: a scan that only knows double quotes is blind to the
 *  other spellings. */
const QUOTES = String.fromCharCode(34, 39, 96);
const legacyKeyPatterns = (suffix: string): RegExp[] => {
  const quoted = `[${QUOTES}]${suffix}[${QUOTES}]`;
  const concatenated = Array.from({ length: suffix.length - 1 }, (_, index) => {
    const left = suffix.slice(0, index + 1);
    const right = suffix.slice(index + 1);
    return `[${QUOTES}]${left}[${QUOTES}]\\s*\\+\\s*[${QUOTES}]${right}[${QUOTES}]`;
  });
  return [quoted, ...concatenated].map(pattern => new RegExp(pattern, "g"));
};

/** Files naming a pre-aggregation key in code (comments stripped). */
const legacyKeyHits = (sources: Map<string, string>): Map<string, number> => {
  const hits = new Map<string, number>();
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    let count = 0;
    for (const suffix of LEGACY_SUFFIXES) {
      for (const re of legacyKeyPatterns(suffix)) {
        count += code.match(re)?.length ?? 0;
      }
    }
    if (count > 0) hits.set(file, count);
  }
  return hits;
};

/** Timer constructions in one module's source: a direct debounce, a debounce
 *  imported under an alias, and a bare setTimeout all count. */
const timerSites = (src: string): { debounce: number; setTimeout: number } => {
  const code = codeOnly(src);
  const aliases = [
    ...code.matchAll(/import\s*\{[^}]*\bdebounce\s+as\s+(\w+)[^}]*\}/g),
  ].map(match => match[1]);
  const debounce =
    (code.match(/\bdebounce\s*\(/g)?.length ?? 0) +
    aliases.reduce(
      (total, alias) =>
        total + (code.match(new RegExp(`\\b${alias}\\s*\\(`, "g"))?.length ?? 0),
      0,
    );
  return {
    debounce,
    setTimeout: code.match(/\bsetTimeout\s*\(/g)?.length ?? 0,
  };
};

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
    expect(timerSites(readJs(LAYER_DOC))).toEqual({ debounce: 1, setTimeout: 0 });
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

  it("turns RED on a reader of a pre-aggregation key in any spelling", () => {
    const injected = new Map(sources);
    injected.set(
      "core/layer/model/fake.ts",
      'const key = scopedStorageKey(map, "layer_state");',
    );
    injected.set(
      "core/layer/model/fake-single.ts",
      "const key = scopedStorageKey(map, 'layer_state');",
    );
    injected.set(
      "core/layer/model/fake-template.ts",
      `const key = scopedStorageKey(map, \`layer_state\`);`,
    );
    injected.set("core/layer/model/fake-concat.ts", 'const key = "layer_" + "state";');
    expect([...legacyKeyHits(injected).keys()].sort()).toEqual([
      "core/layer/model/fake-concat.ts",
      "core/layer/model/fake-single.ts",
      "core/layer/model/fake-template.ts",
      "core/layer/model/fake.ts",
      "core/layer/model/layerDoc.ts",
    ]);
  });

  it("turns RED on a second timer or a second debounce value", () => {
    expect(
      timerSites(`${readJs(LAYER_DOC)}\nconst t = debounce(fn, 1);`).debounce,
    ).toBe(2);
    expect(
      timerSites(
        `${readJs(LAYER_DOC)}\nimport { debounce as later } from "#platform/debounce.js";\nlater(fn, 1);`,
      ).debounce,
    ).toBe(2);
    expect(
      timerSites(`${readJs(LAYER_DOC)}\nwindow.setTimeout(fn, 1);`).setTimeout,
    ).toBe(1);
    const injected = new Map(sources);
    injected.set("control/LayerControl/fake.ts", "const SAVE_DEBOUNCE_MS = 50;");
    expect(debounceValueDeclarations(injected)).toHaveLength(2);
  });
});
