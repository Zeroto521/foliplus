// test/js/guard/config-entry-contract — CONFIG types stay bound per control and leak-free.
//
// Batch C of the config-schema audit: four invariants over the generated Config<Name> types.
// The entry registry is exhaustive; each entry binds only its own type; required keys get no JS
// nullish/logical-or default; the flat ComponentConfig escape hatch never reaches control/.
// Comments are stripped before scanning so a doc comment never counts as a violation.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "#script/check/lib/source-scan.mjs";

const ROOT = resolve(".");
const CONTROL_ROOT = join(ROOT, "foliplus/js/control");
const SCHEMA_FILE = join(ROOT, "foliplus/js/config-schema.ts");

/** Control directory -> generated Config<Name> its entry must bind. */
const ENTRY_CONFIG: Record<string, string> = {
  ExportControl: "ConfigExport",
  FullscreenControl: "ConfigFullscreen",
  HeatmapControl: "ConfigHeatmap",
  LayerControl: "ConfigLayer",
  LocateControl: "ConfigLocate",
  MeasureControl: "ConfigMeasure",
  ScaleControl: "ConfigScale",
  SearchControl: "ConfigSearch",
};

const controlDirs = (): string[] =>
  readdirSync(CONTROL_ROOT)
    .filter(name => statSync(join(CONTROL_ROOT, name)).isDirectory())
    .sort();

const sourceFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(join(CONTROL_ROOT, dir), {
    withFileTypes: true,
  })) {
    const rel = join(dir, entry.name).replace(/\\/g, "/");
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
};

const cleanSource = (rel: string): string =>
  stripComments(readFileSync(join(CONTROL_ROOT, rel), "utf8"));

const configToDir = (type: string): string | undefined =>
  Object.keys(ENTRY_CONFIG).find(dir => ENTRY_CONFIG[dir] === type);

/** Required keys of a generated Config<Name>: fields without a '?'. */
const requiredKeys = (control: string): Set<string> => {
  const iface = ENTRY_CONFIG[control];
  const lines = readFileSync(SCHEMA_FILE, "utf8").split("\n");
  const start = lines.findIndex(line =>
    line.startsWith(`interface ${iface} extends ConfigCommon {`),
  );
  const keys = new Set<string>();
  if (start < 0) return keys;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("}")) break;
    const field = line.match(/^  ([a-z_]+)(\?)?:/);
    if (field && !field[2]) keys.add(field[1]);
  }
  return keys;
};

/** Python writes every required field, so any JS default hides drift. */
const DEFAULT_FALLBACK_RE = /\b(?:CONFIG|config)\s*\.\s*([a-z_]+)\s*(\?\?=?|\|\|)/g;

const findRequiredFallbacks = (
  text: string,
  rel: string,
  required: Set<string>,
): string[] => {
  const code: string = stripComments(text);
  const hits: string[] = [];
  for (const match of code.matchAll(DEFAULT_FALLBACK_RE)) {
    const key = match[1];
    if (!required.has(key)) continue;
    const line = code.slice(0, match.index ?? 0).split("\n").length;
    hits.push(`${rel}:${line}: ${key} ${match[2].trim()} <default>`);
  }
  return hits;
};

describe("generated CONFIG contract", () => {
  it("entry registry covers every control directory", () => {
    expect(Object.keys(ENTRY_CONFIG).sort()).toEqual(controlDirs());
  });

  it("each entry binds its own Config<Name> through defineControl", () => {
    const bad: string[] = [];
    for (const dir of controlDirs()) {
      const src = cleanSource(`${dir}/index.ts`);
      const found = [...src.matchAll(/defineControl\s*<\s*[^>]*?,\s*(Config\w+)\s*>/g)];
      if (found.length !== 1 || found[0][1] !== ENTRY_CONFIG[dir]) {
        bad.push(
          `${dir}/index.ts: expected <..., ${ENTRY_CONFIG[dir]}>, got ${found.map(m => m[1]).join(",") || "none"}`,
        );
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("no control uses a foreign Config<Name>", () => {
    const leaks: string[] = [];
    for (const dir of controlDirs()) {
      for (const rel of sourceFiles(dir)) {
        const code = cleanSource(rel);
        for (const match of code.matchAll(/\bConfig([A-Z]\w*)\b/g)) {
          const type = `Config${match[1]}`;
          const owner = configToDir(type);
          if (!owner || owner === dir) continue;
          const line = code.slice(0, match.index ?? 0).split("\n").length;
          leaks.push(`${rel}:${line}: ${type} belongs to ${owner}`);
        }
      }
    }
    expect(leaks, leaks.join("\n")).toEqual([]);
  });

  it("required CONFIG keys have no JS nullish or logical-or fallback", () => {
    const violations: string[] = [];
    for (const dir of controlDirs()) {
      const required = requiredKeys(dir);
      for (const rel of sourceFiles(dir)) {
        violations.push(...findRequiredFallbacks(cleanSource(rel), rel, required));
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("control layer never spells the flat ComponentConfig escape hatch", () => {
    const leaks: string[] = [];
    for (const dir of controlDirs()) {
      for (const rel of sourceFiles(dir)) {
        const code = cleanSource(rel);
        for (const match of code.matchAll(/\bComponentConfig\b/g)) {
          const line = code.slice(0, match.index ?? 0).split("\n").length;
          leaks.push(`${rel}:${line}: ComponentConfig`);
        }
      }
    }
    expect(leaks, leaks.join("\n")).toEqual([]);
  });

  it("counter-proof: registry and scanners are not decorative", () => {
    expect(Object.keys(ENTRY_CONFIG)).toContain("ScaleControl");
    expect(configToDir("ConfigScale")).toBe("ScaleControl");
    expect(configToDir("ConfigHeatmap")).toBe("HeatmapControl");
    expect(configToDir("ConfigMissing")).toBeUndefined();
    const required = requiredKeys("LocateControl");
    expect(required.has("zoom")).toBe(true);
    expect(
      findRequiredFallbacks("const zoom = config.zoom ?? 15;", "fixture.ts", required),
    ).toHaveLength(1);
    expect(
      findRequiredFallbacks(
        "const zoom = config.not_required || 15;",
        "fixture.ts",
        required,
      ),
    ).toEqual([]);
    expect(
      findRequiredFallbacks(
        "// const zoom = config.zoom ?? 15;",
        "fixture.ts",
        required,
      ),
    ).toEqual([]);
    expect(
      stripComments("type Loose = ComponentConfig;").includes("ComponentConfig"),
    ).toBe(true);
  });
});
