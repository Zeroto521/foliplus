// test/js/guard/layerdoc-single-record — the aggregated LayerDoc record keeps
// one key, one debounce value and exactly one flush timer, owned by the generic
// persistence kernel. A second storage suffix, a second debounce value or a
// second timer construction is a regression: one record owns order/intent/ui.
import { walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const JS_ROOT = resolve(ROOT, "foliplus/js");
/** Paths in this file are relative to foliplus/js (the walked root). */
const LAYER_DOC_INDEX = "core/layer/model/layerDoc/index.ts";
/** The record identity and domain registry: the suffix and debounce owner. */
const LAYER_DOC_RECORD = "core/layer/model/layerDoc/record.ts";
/** The generic kernel that owns the record's single flush timer. */
const KERNEL_QUEUE = "core/persistence/queue.ts";
const SUFFIX = "layer_doc";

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
  [LAYER_DOC_RECORD]: "the aggregated record's suffix declaration",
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
    expect(sources.has(LAYER_DOC_INDEX)).toBe(true);
    expect(sources.has(LAYER_DOC_RECORD)).toBe(true);
  });

  it("declares the layer_doc suffix exactly once, in record.ts", () => {
    const declarations = suffixDeclarations(sources).filter(d => d.suffix === SUFFIX);
    expect(declarations).toEqual([{ file: LAYER_DOC_RECORD, suffix: SUFFIX }]);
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

  it("declares the debounce value once and leaves the one timer to the kernel", () => {
    // The LayerDoc facade owns the value, the generic kernel owns the timer.
    expect(timerSites(readJs(LAYER_DOC_RECORD))).toEqual({
      debounce: 0,
      setTimeout: 0,
    });
    expect(debounceValueDeclarations(sources)).toEqual([
      { file: LAYER_DOC_RECORD, value: "100" },
    ]);
    expect(
      readJs(KERNEL_QUEUE).match(/timers\.timeout\(\s*FLUSH_TIMER/g)?.length ?? 0,
    ).toBe(1);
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

  it("turns RED on an injected timer or a second debounce value", () => {
    expect(
      timerSites(`${readJs(LAYER_DOC_RECORD)}\nconst t = debounce(fn, 1);`).debounce,
    ).toBe(1);
    expect(
      timerSites(
        `${readJs(LAYER_DOC_RECORD)}\nimport { debounce as later } from "#platform/debounce.js";\nlater(fn, 1);`,
      ).debounce,
    ).toBe(1);
    expect(
      timerSites(`${readJs(LAYER_DOC_RECORD)}\nwindow.setTimeout(fn, 1);`).setTimeout,
    ).toBe(1);
    const injected = new Map(sources);
    injected.set("control/LayerControl/fake.ts", "const SAVE_DEBOUNCE_MS = 50;");
    expect(debounceValueDeclarations(injected)).toHaveLength(2);
    expect(
      `${readJs(KERNEL_QUEUE)}\nstate.timers.timeout(FLUSH_TIMER, () => {}, 1);`.match(
        /timers\.timeout\(\s*FLUSH_TIMER/g,
      )?.length,
    ).toBe(2);
  });
});
