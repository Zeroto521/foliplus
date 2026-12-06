// test/js/guard/filter-predicate-cache — compiled filter predicates and the leaf-set memo key by
// filter content, never by layer identity alone, and share one invalidation funnel.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FILTER = "foliplus/js/core/layer/resolve/filter.ts";
const FEATURE = "foliplus/js/core/layer/resolve/filterFeature.ts";
const read = (file: string): string => readFileSync(resolve(ROOT, file), "utf8");

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

describe("filter predicate cache", () => {
  it("keys the compiled predicate by filterKey, never by a layer object", () => {
    const code = stripComments(read(FILTER));
    const block = code.match(/const compileFilter[\s\S]*?\n};/)?.[0] ?? "";
    expect(block).toMatch(/filterKey\(filter\)/);
    expect(block).not.toMatch(/WeakMap|layer|owner|stamp/);
  });

  it("keys the leaf-set memo by feature snapshot + filterKey + revision", () => {
    const code = stripComments(read(FEATURE));
    expect(code).toMatch(/WeakMap<ReadonlyArray<FilterFeature>/);
    expect(code).toMatch(/entry\.filterKey === key/);
    expect(code).toMatch(/entry\??\.revision === opts\.revision/);
  });

  it("has exactly one leaf-set memo invalidation funnel", () => {
    const code = stripComments(read(FEATURE));
    const deletes = [...code.matchAll(/memoByFeatures\.delete\(/g)];
    expect(deletes).toHaveLength(1);
    const funnel = code.match(/const invalidateFilterLeafSet[\s\S]*?\n};/)?.[0] ?? "";
    expect(funnel).toMatch(/memoByFeatures\.delete\(/);
  });

  it("RED: a memo keyed by layer identity alone is detected", () => {
    const rogue = "const compiledCache = new WeakMap<object, CompiledPredicate>();";
    expect(/WeakMap<object/.test(rogue)).toBe(true);
    const code = stripComments(read(FILTER));
    expect(code).not.toMatch(/WeakMap\s*<\s*object/);
  });

  it("RED: a second invalidation site is detected", () => {
    const code = stripComments(read(FEATURE));
    const injected = `${code}\nmemoByFeatures.delete(features);`;
    expect([...injected.matchAll(/memoByFeatures\.delete\(/g)]).toHaveLength(2);
    expect([...code.matchAll(/memoByFeatures\.delete\(/g)]).toHaveLength(1);
  });
});
