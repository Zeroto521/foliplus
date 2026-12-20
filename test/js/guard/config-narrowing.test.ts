import { childDirectoryNames, walkFiles } from "./shared/source-scan.js";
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
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(".");
const CONTROL_ROOT = resolve(REPO_ROOT, "foliplus/js/control");

/** Controls whose entry still uses the flat ComponentConfig, and the task that
 *  removes the entry. Batch B narrowed the last five (Export/Fullscreen/
 *  Layer/Locate/Scale), so the burn-down list is now empty. */
// Every control now references its own Config<Name>; an empty burn-down list
// means a fresh flat ComponentConfig annotation fails immediately.
const NOT_YET_NARROWED: Record<string, string> = {};

const controlDirs = (): string[] => childDirectoryNames(CONTROL_ROOT);

const sources = (dir: string): string[] =>
  [...walkFiles(join(CONTROL_ROOT, dir), { extensions: [".ts"] })].map(file =>
    relative(CONTROL_ROOT, file).replace(/\\/g, "/"),
  );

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

/** The text of a module-scope line that is not inside an arrow body.
 *
 *  An arrow body is function scope, so a CONFIG/map read there is not a
 *  module-level read. A body ends at `;`, `,` or the closing bracket of its
 *  enclosing expression; a `:` ends it only when the arrow is the consequent of
 *  a ternary (`flag ? () => a : b`), tracked by the open `?` at the arrow's
 *  depth. A colon inside the body (`() => y ? a : b`) pairs with a `?` opened
 *  after the arrow and must not end it. */
const outsideArrowBodies = (line: string): string => {
  let depth = 0;
  const questions: number[] = [];
  const bodies: { depth: number; ternary: boolean }[] = [];
  let out = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "=" && line[i + 1] === ">") {
      bodies.push({ depth, ternary: questions.includes(depth) });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      while (bodies.length > 0 && bodies[bodies.length - 1].depth > depth) {
        bodies.pop();
      }
    }
    if (ch === "?" && line[i + 1] !== ".") questions.push(depth);
    if (ch === ":") {
      if (questions[questions.length - 1] === depth) questions.pop();
      const body = bodies[bodies.length - 1];
      if (body?.ternary === true && body.depth === depth) bodies.pop();
    }
    const body = bodies[bodies.length - 1];
    if (body !== undefined && body.depth === depth && (ch === ";" || ch === ",")) {
      bodies.pop();
    }
    if (bodies.length === 0) out += ch;
  }
  return out;
};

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
      // Arrow bodies are function scope; everything else on the line is
      // module scope. The parameter list before an arrow is a binding, not a
      // free-variable read either.
      const line = outsideArrowBodies(raw)
        .replace(/^\s*(?:export\s+)?(?:default\s+)?/, "")
        .replace(/\([^)]*\)\s*$/, "");
      const bodyArrow = [...raw.matchAll(/=>/g)].at(-1);
      if (
        bodyArrow?.index !== undefined &&
        !/[^\s;]/.test(raw.slice(bodyArrow.index + 2))
      ) {
        arrowContinuation = true;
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

  it("reads the last arrow as the body arrow, not the first", () => {
    // A return type arrow is not the body: the body starts after the last one,
    // so the indented read below belongs to the function, not module scope.
    expect(
      moduleLevelFreeReads("const probe = (): (() => void) =>\n  CONFIG.name;\n"),
    ).toEqual([]);
    // A default parameter runs when the function is called, not when the
    // module is defined, so the read inside it is function scope too.
    expect(
      moduleLevelFreeReads("const probe = (cb = () => CONFIG.name) => cb;\n"),
    ).toEqual([]);
  });

  it("reports a module-level read after an arrow operand (ternary)", () => {
    // The arrow is the ternary consequent: its body ends at `:`, and the else
    // branch runs at module scope. Taking the first arrow as the body arrow
    // used to swallow `CONFIG.b`.
    const line = "export const x = flag ? () => CONFIG.a : CONFIG.b;";
    expect(moduleLevelFreeReads(`${line}\n`)).toEqual([line]);
  });

  it("keeps a nested arrow body out of module scope", () => {
    expect(moduleLevelFreeReads("const f = () => () => CONFIG.x;\n")).toEqual([]);
  });

  it("keeps module-scope reads across mixed line endings", () => {
    expect(
      moduleLevelFreeReads("const a = 1;\r\nconst bad = CONFIG.name;\r\n"),
    ).toEqual(["const bad = CONFIG.name;"]);
    expect(
      moduleLevelFreeReads("const probe = () =>\r\n  CONFIG.name;\r\n"),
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
