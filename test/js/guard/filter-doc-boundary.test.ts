// test/js/guard/filter-doc-boundary — filter intents have one document shape and no second writer.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walk(JS_ROOT)) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const q = String.fromCharCode(96);
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const strip = (src: string): string =>
  stripComments(src).replace(
    new RegExp(
      `"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|${q}(?:\\\\.|[^${q}\\\\])*${q}`,
      "g",
    ),
    "",
  );

const MODEL = "core/layer/model/filterIntent.ts";

const violations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, raw] of Object.entries(files)) {
    const src = stripComments(raw);
    const code = strip(raw);
    if (/\blayerFilters\b/.test(code)) found.push(`${file}: layerFilters`);
    if (/\bfiltersTouched\s*[:=]/.test(code)) {
      found.push(`${file}: filtersTouched field`);
    }
    if (file.startsWith("control/") && /filter_store/.test(code)) {
      found.push(`${file}: raw filter_store key outside the model`);
    }
    if (
      file.startsWith("control/") &&
      /filterStore\.(?:getFilter|setFilter|drop|reset)\([^,]+,\s*["']/.test(src)
    ) {
      found.push(`${file}: literal filter namespace at a call site`);
    }
  }
  const model = strip(files[MODEL] ?? "");
  for (const banned of [
    "revisionStore",
    "hiddenSets",
    "#platform/storage",
    "document.body",
    "L.",
  ]) {
    if (model.includes(banned)) found.push(`${MODEL}: ${banned}`);
  }
  if (
    !/FILTER_SOURCE\.GENERIC/.test(model) ||
    !/HEATMAP_NAMESPACE_PREFIX/.test(model)
  ) {
    found.push(`${MODEL}: namespace is not derived from FILTER_SOURCE`);
  }
  if (!/touched:\s*true,\s*value:\s*null/.test(model)) {
    found.push(`${MODEL}: tombstone write is missing`);
  }
  if (!/delete byNamespace\[namespace\]/.test(model)) {
    found.push(`${MODEL}: reset must delete the intent, not write a tombstone`);
  }
  return found;
};

describe("filter document boundary (T4)", () => {
  it("accepts the current production tree", () => {
    expect(violations(sources())).toEqual([]);
  });

  it("rejects a second filter mirror (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = "const layerFilters = new Map();";
    expect(violations(src)).toContain("control/LayerControl/probe.ts: layerFilters");
  });

  it("rejects a literal namespace at a call site (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = 'filterStore.getFilter(id, "generic");';
    expect(violations(src)).toContain(
      "control/LayerControl/probe.ts: literal filter namespace at a call site",
    );
  });

  it("rejects a revision-store write in the pure model (death control)", () => {
    const src = sources();
    src[MODEL] = `${src[MODEL] ?? ""}\nrevisionStore.bump(`;
    expect(violations(src)).toContain(`${MODEL}: revisionStore`);
  });
});
