// test/js/guard/config-entry-contract — CONFIG types stay bound per control and leak-free.
//
// Batch C of the config-schema audit: three invariants over the generated Config<Name> types.
// The entry registry is exhaustive; each entry binds only its own type; no control uses an
// unregistered or foreign config type; the flat ComponentConfig escape hatch never reaches
// control/. Required-field fallbacks are owned by config-default-fallback.test.ts through the
// shared source-scan idiom scanner — this file deliberately has no second copy.
// Comments are stripped before scanning so a doc comment never counts as a violation.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "#script/check/lib/source-scan.mjs";

const ROOT = resolve(".");
const CONTROL_ROOT = join(ROOT, "foliplus/js/control");

/** Control directory -> generated Config<Name> its entry must bind.
 *  Deliberately a hand-maintained single-point mapping: adding a control must
 *  update this table here, and the registry-vs-directory assertion below stays
 *  RED until that sync is made. Do not derive the binding from file names. */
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
          const line = code.slice(0, match.index ?? 0).split("\n").length;
          if (!owner) {
            leaks.push(`${rel}:${line}: ${type} is not a registered config`);
            continue;
          }
          if (owner === dir) continue;
          leaks.push(`${rel}:${line}: ${type} belongs to ${owner}`);
        }
      }
    }
    expect(leaks, leaks.join("\n")).toEqual([]);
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
    expect(configToDir("ConfigGhost")).toBeUndefined();
    expect(
      stripComments("type Loose = ComponentConfig;").includes("ComponentConfig"),
    ).toBe(true);
  });
});
