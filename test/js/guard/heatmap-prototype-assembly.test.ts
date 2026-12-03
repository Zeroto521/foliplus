// test/js/guard/heatmap-prototype-assembly — HeatmapManager's prototype has one implicit author at most.
// Batch A installed 46 delegated methods with Object.assign(HeatmapManager.prototype, ...)
// and declared them with `declare <name>` placeholders in core.ts. Batch B replaces both
// with explicit class methods. B0 freezes the legacy shape: those two sites are the only
// sanctioned ones; any NEW Object.assign prototype build or declare placeholder elsewhere
// is RED. B3 deletes both sites, yielding a true zero state with no allowance change.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const MANAGER = resolve(ROOT, "foliplus/js/control/HeatmapControl/manager");
const LEGACY_ASSIGN = "foliplus/js/control/HeatmapControl/manager/surface.ts";
const LEGACY_DECLARE = "foliplus/js/control/HeatmapControl/manager/core.ts";
const BANNED_ASSIGN = /Object\s*\.\s*assign\s*\(\s*HeatmapManager\s*\.\s*prototype/g;
const BANNED_DECLARE = /^\s*declare\s+[A-Za-z_$][\w$]*\s*[:(]/gm;

const tsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) return tsFiles(p);
    return entry.name.endsWith(".ts") ? [p] : [];
  });

const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

const lineOf = (src: string, index: number): number =>
  src.slice(0, index).split("\n").length;

const violations = (sources: Record<string, string> = {}): string[] => {
  const out: string[] = [];
  for (const file of tsFiles(MANAGER)) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const src = codeOnly(sources[rel] ?? readFileSync(file, "utf8"));
    for (const m of src.matchAll(BANNED_ASSIGN)) {
      if (rel !== LEGACY_ASSIGN) {
        out.push(
          `${rel}:${lineOf(src, m.index ?? 0)}: Object.assign onto HeatmapManager.prototype`,
        );
      }
    }
    for (const m of src.matchAll(BANNED_DECLARE)) {
      if (rel !== LEGACY_DECLARE) {
        out.push(
          `${rel}:${lineOf(src, m.index ?? 0)}: declare placeholder outside the legacy core.ts site`,
        );
      }
    }
  }
  return out;
};

describe("heatmap prototype assembly (B0 freeze)", () => {
  it("has no prototype assembly or declare placeholder outside the two legacy sites", () => {
    expect(tsFiles(MANAGER).length).toBeGreaterThan(0);
    expect(violations()).toEqual([]);
  });

  it("an Object.assign prototype build in the wrong file is RED", () => {
    const rogue = "Object.assign(HeatmapManager.prototype, surfaceMethods);";
    expect(
      violations({ [LEGACY_DECLARE]: rogue }).some(v => v.includes("Object.assign")),
    ).toBe(true);
  });

  it("a declare placeholder in the wrong file is RED", () => {
    const rogue = "declare redrawHeatmap: () => void;";
    expect(
      violations({ [LEGACY_ASSIGN]: rogue }).some(v =>
        v.includes("declare placeholder"),
      ),
    ).toBe(true);
  });

  it("comments describing the old mechanism do not trip the guard", () => {
    const commented = "// Object.assign(HeatmapManager.prototype, surfaceMethods);";
    expect(violations({ [LEGACY_DECLARE]: commented })).toEqual([]);
  });
});
