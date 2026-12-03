// test/js/guard/config-narrowing — every control narrows its CONFIG to its own schema.
//
// foliplus/js/config-schema.ts generates one strict Config<Name> interface per
// control, but the flat ComponentConfig carries a [key: string]: unknown escape
// hatch, so a misspelt CONFIG key type-checks and is undefined at runtime.
// Each control entry narrows the IIFE global once (CONFIG as Config<Name>) and
// hands the typed config down; this guard pins that a control directory
// references its own Config<Name>. The allowlist is a burn-down list: a control
// still on the flat type names the task that narrows it, and once it is
// narrowed the entry must be deleted (a stale entry fails the guard).
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(".");
const CONTROL_ROOT = resolve(REPO_ROOT, "foliplus/js/control");

/** Controls whose entry still uses the flat ComponentConfig, and the task that
 *  removes the entry. Batch B narrowed the last five (Export/Fullscreen/
 *  Layer/Locate/Scale), so the burn-down list is now empty. */
// Every control now references its own Config<Name>; an empty burn-down list
// means a fresh flat ComponentConfig annotation fails immediately.
const NOT_YET_NARROWED: Record<string, string> = {};

const controlDirs = (): string[] =>
  readdirSync(CONTROL_ROOT)
    .filter(name => statSync(join(CONTROL_ROOT, name)).isDirectory())
    .sort();

const sources = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(join(CONTROL_ROOT, dir), {
    withFileTypes: true,
  })) {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel.replace(/\\/g, "/"));
  }
  return out;
};

const configType = (dir: string): string => `Config${dir.replace(/Control$/, "")}`;

const references = (dir: string, type: string): boolean =>
  sources(dir).some(rel =>
    readFileSync(join(CONTROL_ROOT, rel), "utf8").includes(type),
  );

describe("every control narrows CONFIG to its own Config<Name>", () => {
  it("names only controls that exist", () => {
    const dirs = controlDirs();
    const unknown = Object.keys(NOT_YET_NARROWED).filter(dir => !dirs.includes(dir));
    expect(
      unknown,
      `NOT_YET_NARROWED names a control directory that does not exist: ${unknown.join(", ")}`,
    ).toEqual([]);
  });

  it("has no control reading the flat escape-hatch type", () => {
    const flat = controlDirs()
      .filter(dir => !(dir in NOT_YET_NARROWED))
      .filter(dir => !references(dir, configType(dir)))
      .map(dir => `${dir} should reference ${configType(dir)}`);
    expect(
      flat,
      `narrow the entry (CONFIG as Config<Name>) so a misspelt read fails typecheck: ${flat.join(", ")}`,
    ).toEqual([]);
  });

  it("keeps the burn-down list honest", () => {
    const stale = Object.keys(NOT_YET_NARROWED)
      .filter(dir => references(dir, configType(dir)))
      .map(
        dir =>
          `${dir} already references ${configType(dir)} (recorded as ${NOT_YET_NARROWED[dir]}): delete its NOT_YET_NARROWED entry`,
      );
    expect(stale, stale.join("; ")).toEqual([]);
  });
});

// ── Non-entry modules: IIFE free variables are read only inside functions ──
// A component bundle wraps each entry in an IIFE where CONFIG and map are free
// variables. An entry module narrows CONFIG once at module scope (the check
// above); every other module must read those variables inside a function so a
// late test import cannot capture a stale config/map. Pre-existing reads that
// are intentional IIFE bindings are listed below with a reason; the list is a
// burn-down list and a stale entry fails the guard.
const MODULE_LEVEL_FREE_READ_ALLOWLIST: Record<string, string> = {
  "ExportControl/const.ts":
    "module-level STORAGE key is built from the same IIFE map every entry uses; key shape is pinned by storage-key-scope",
  "ExportControl/manager.ts":
    "translator bound once per component bundle, same as the entry's CONFIG narrow; manager owns ConfigExport on its instance",
  "ExportControl/persistence.ts":
    "translator bound once per bundle; persistence reads only CONFIG-derived text",
  "ExportControl/renderer/util.ts":
    "logger name from CONFIG.name is stable for the bundle lifetime; pure helper module",
  "ExportControl/session.ts":
    "translator/logger bound once per bundle; session is created by the entry's control instance",
  "ExportControl/util.ts": "translator bound once per bundle; pure helper module",
  "HeatmapControl/const.ts":
    "module-level STORAGE key from the IIFE map; key shape is pinned by storage-key-scope",
  "LayerControl/const.ts":
    "module-level STORAGE key from the IIFE map; key shape is pinned by storage-key-scope",
  "MeasureControl/const.ts":
    "module-level STORAGE key from the IIFE map; key shape is pinned by storage-key-scope",
};

const CODE_ONLY = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => " ".repeat(m.length));

/** Module-level value reads of the IIFE free variables. Brace depth is taken
 *  before the line: a read inside a function/class body is depth > 0 and legal.
 *  Type annotations (`map: L.Map`) and `.map()` calls are not reads. */
const moduleLevelFreeReads = (src: string): string[] => {
  let depth = 0;
  // An arrow whose body starts on the next line keeps the body open until a
  // semicolon (or a brace, which raises depth) closes it.
  let arrowContinuation = false;
  const hits: string[] = [];
  for (const raw of CODE_ONLY(src).split(/\r?\n/)) {
    const before = depth;
    for (const ch of raw) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    const atModuleScope = before === 0 && !arrowContinuation;
    if (arrowContinuation && (raw.includes(";") || before !== 0)) {
      arrowContinuation = false;
    }
    if (atModuleScope) {
      // `export const x = CONFIG.y` is a real module-level read: strip the
      // export keyword instead of skipping the whole line. Pure re-exports and
      // type exports carry no value read and pass the check below naturally.
      let line = raw.replace(/^\s*(?:export\s+)?(?:default\s+)?/, "");
      // Everything after `=>` is a function body (including a single-line
      // arrow), not a module-level read. The parameter list before it is a
      // binding, not a free-variable read either.
      const arrowAt = line.indexOf("=>");
      if (arrowAt >= 0) {
        line = line.slice(0, arrowAt).replace(/\([^)]*\)\s*$/, "");
        if (!/[^\s;]/.test(raw.slice(raw.indexOf("=>") + 2))) {
          arrowContinuation = true;
        }
      }
      if (
        /\bCONFIG\b/.test(line) ||
        (/(^|[^.\w])map\b/.test(line) && !/\bmap\s*:/.test(line))
      ) {
        hits.push(raw.trim());
      }
    }
  }
  return hits;
};

describe("non-entry control modules read IIFE free variables inside functions", () => {
  it("flags module-level CONFIG/map reads outside entry modules", () => {
    const offenders = controlDirs().flatMap(dir =>
      sources(dir)
        .filter(rel => rel !== `${dir}/index.ts`)
        .filter(rel => !(rel in MODULE_LEVEL_FREE_READ_ALLOWLIST))
        .flatMap(rel =>
          moduleLevelFreeReads(readFileSync(join(CONTROL_ROOT, rel), "utf8")).map(
            text => `${rel}: ${text}`,
          ),
        ),
    );
    expect(
      offenders,
      "read CONFIG/map inside a function (constructor injection is preferred); never at module scope in a non-entry module",
    ).toEqual([]);
  });

  it("flags an exported module-level CONFIG read, but not a single-line arrow body", () => {
    expect(
      moduleLevelFreeReads("export const badProbe = CONFIG.name;\n"),
      "an export prefix does not make a module-level read legal",
    ).toEqual(["export const badProbe = CONFIG.name;"]);
    expect(
      moduleLevelFreeReads("const probe = () => CONFIG.name;\n"),
      "a single-line arrow body is inside a function, not module scope",
    ).toEqual([]);
  });

  it("keeps the free-read allowlist honest", () => {
    const stale = Object.keys(MODULE_LEVEL_FREE_READ_ALLOWLIST).filter(rel => {
      const file = join(CONTROL_ROOT, rel);
      return (
        !sources(rel.split("/")[0]).includes(rel) ||
        moduleLevelFreeReads(readFileSync(file, "utf8")).length === 0
      );
    });
    expect(stale, stale.join("; ")).toEqual([]);
  });
});
