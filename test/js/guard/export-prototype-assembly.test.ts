// test/js/guard/export-prototype-assembly — ExportManager's prototype has one sanctioned author.
// Batch A installed the crop/persistence/session method tables with a single
// Object.assign(ExportManager.prototype, ...) at manager.ts. Batch B (B4) replaces
// it with explicit createX composition. B0 freezes the legacy shape: that call is
// the only sanctioned prototype build under ExportControl; any NEW one elsewhere,
// a second one, or the absence of the frozen one is RED. When B4 lands, this
// guard's target moves to the generalized prototype-assembly guard.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DIR = resolve(ROOT, "foliplus/js/control/ExportControl");
const LEGACY_ASSIGN = "foliplus/js/control/ExportControl/manager.ts";
const BANNED_ASSIGN = /Object\s*\.\s*assign\s*\(\s*ExportManager\s*\.\s*prototype/g;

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
  let sanctioned = 0;
  for (const file of tsFiles(DIR)) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const src = codeOnly(sources[rel] ?? readFileSync(file, "utf8"));
    for (const m of src.matchAll(BANNED_ASSIGN)) {
      if (rel === LEGACY_ASSIGN) {
        sanctioned += 1;
        continue;
      }
      out.push(
        `${rel}:${lineOf(src, m.index ?? 0)}: Object.assign onto ExportManager.prototype outside manager.ts`,
      );
    }
  }
  if (sanctioned === 0) {
    out.push(
      `${LEGACY_ASSIGN}: the frozen Object.assign assembly is gone; B4 has landed — retarget this guard at the generalized prototype-assembly guard`,
    );
  } else if (sanctioned > 1) {
    out.push(
      `${LEGACY_ASSIGN}: expected exactly 1 sanctioned Object.assign assembly, found ${sanctioned}`,
    );
  }
  return out;
};

describe("export prototype assembly (B0 freeze)", () => {
  it("keeps exactly one sanctioned prototype assembly under ExportControl", () => {
    expect(tsFiles(DIR).length).toBeGreaterThan(0);
    expect(violations()).toEqual([]);
  });

  it("an Object.assign prototype build in another ExportControl file is RED", () => {
    const rogue = "Object.assign(ExportManager.prototype, cropMethods);";
    expect(
      violations({ "foliplus/js/control/ExportControl/crop.ts": rogue }).some(v =>
        v.includes("outside manager.ts"),
      ),
    ).toBe(true);
  });

  it("a second assembly in manager.ts is RED", () => {
    const twice = [
      "Object.assign(ExportManager.prototype, cropMethods);",
      "Object.assign(ExportManager.prototype, sessionMethods);",
    ].join("\n");
    expect(
      violations({ [LEGACY_ASSIGN]: twice }).some(v =>
        v.includes("expected exactly 1 sanctioned"),
      ),
    ).toBe(true);
  });

  it("the absence of the frozen assembly is RED (B4 retarget marker)", () => {
    const empty = "const cropMethods = {};\nexport { cropMethods };";
    expect(
      violations({ [LEGACY_ASSIGN]: empty }).some(v => v.includes("B4 has landed")),
    ).toBe(true);
  });

  it("comments describing the assembly do not trip the guard", () => {
    const commented = [
      "// Object.assign(ExportManager.prototype, cropMethods);",
      "Object.assign(ExportManager.prototype, cropMethods);",
    ].join("\n");
    expect(violations({ [LEGACY_ASSIGN]: commented })).toEqual([]);
  });
});
