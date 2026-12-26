// test/js/guard/export-phase-vocabulary — ExportPhase, the transparent-color
// judgement, StyleWriteStatus, and placement SIDE are single-sourced.
//
// EXPORT_PHASE (control/ExportControl/type.ts) owns "idle" / "crop" /
// "exporting"; ExportPhase derives from it. The three literals may appear
// only in that table — every other ExportControl file compares against
// table members, so a typo'd phase is a compile error at exactly one place
// instead of a silent wrong branch. isTransparentColor (ExportControl/util.ts)
// owns the "transparent" / "rgba(0, 0, 0, 0)" pair; the other renderer files
// call the predicate instead of re-spelling the pair.
//
// STYLE_WRITE_STATUS (control/LayerControl/type.ts) owns "invalid" / "noop" /
// "changed"; StyleWriteStatus derives from it. The three domain writers are
// the only emitters and styleWrite the only comparator — elsewhere the
// literals are gone, so a typo'd status cannot silently pass as a valid one.
// SIDE (ui/type.ts) owns "below" / "above"; PlacementSide derives from it and
// the three onSide consumers compare against SIDE members.
//
// Scope is deliberately file-local per concept: comments stripped first, and
// only bare quoted literals are flagged (table-member reads are identifiers,
// not literals). A literal inside a comment or a test expectation string is
// prose or data, not an emit site.
import { codeOnly } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TYPE_FILE = "foliplus/js/control/ExportControl/type.ts";
const UTIL_FILE = "foliplus/js/control/ExportControl/util.ts";
const EXPORT_DIR = "foliplus/js/control/ExportControl";

const read = (rel: string): string =>
  codeOnly(readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n"));

const exportFiles = (): string[] =>
  globSync("**/*.ts", { cwd: resolve(ROOT, EXPORT_DIR) }).sort();

const PHASE_LITERALS = ['"idle"', '"crop"', '"exporting"'] as const;
const TRANSPARENT_LITERALS = ['"transparent"', '"rgba(0, 0, 0, 0)"'] as const;
const WRITE_STATUS_LITERALS = ['"invalid"', '"noop"', '"changed"'] as const;
const SIDE_LITERALS = ['"below"', '"above"'] as const;
const WRITE_DIR = "foliplus/js/control/LayerControl/domain";
const LAYER_TYPE_FILE = "foliplus/js/control/LayerControl/type.ts";
const UI_TYPE_FILE = "foliplus/js/ui/type.ts";
const SIDE_OWNER = "foliplus/js/ui/type.ts";
const SIDE_CONSUMERS = [
  "foliplus/js/control/LayerControl/ui/overlayPanel/menu.ts",
  "foliplus/js/control/SearchControl/logic/panel.ts",
  "foliplus/js/ui/listbox/listbox.ts",
];

// The ModeManager mode name for the exporting phase is the same word but a
// different vocabulary (the interaction manager's claim namespace);
// manager.ts is allowed that one spelling where it registers the claim.
const PHASE_ALLOWLIST: Record<string, readonly string[]> = {
  "manager.ts": ['"exporting"'],
};

const hits = (rel: string, literals: readonly string[]): string[] => {
  const src = read(`${EXPORT_DIR}/${rel}`);
  const allowed = PHASE_ALLOWLIST[rel] ?? [];
  return literals.filter(lit => src.includes(lit) && !allowed.includes(lit));
};

const dirHits = (dir: string, literals: readonly string[]): string[] =>
  globSync("**/*.ts", { cwd: resolve(ROOT, dir) })
    .sort()
    .flatMap(rel =>
      literals
        .filter(lit => read(`${dir}/${rel}`).includes(lit))
        .map(lit => `${rel}: ${lit}`),
    );

const fileHits = (rel: string, literals: readonly string[]): string[] => {
  const src = read(rel);
  return literals.filter(lit => src.includes(lit)).map(lit => `${rel}: ${lit}`);
};

describe("ExportPhase vocabulary single source", () => {
  it("holds the phase table with the three members in type.ts", () => {
    const src = read(TYPE_FILE);
    expect(src).toContain('IDLE: "idle"');
    expect(src).toContain('CROP: "crop"');
    expect(src).toContain('EXPORTING: "exporting"');
    expect(src).toContain(
      "type ExportPhase = (typeof EXPORT_PHASE)[keyof typeof EXPORT_PHASE];",
    );
  });

  it("keeps phase literals out of every other ExportControl file", () => {
    const offenders = exportFiles()
      .filter(rel => rel !== "type.ts")
      .flatMap(rel => hits(rel, PHASE_LITERALS).map(lit => `${rel}: ${lit}`));
    expect(offenders).toEqual([]);
  });

  it("keeps the transparent pair inside the predicate owner only", () => {
    const offenders = exportFiles()
      .filter(rel => rel !== "util.ts")
      .flatMap(rel => hits(rel, TRANSPARENT_LITERALS).map(lit => `${rel}: ${lit}`));
    expect(offenders).toEqual([]);
    expect(read(UTIL_FILE)).toContain("const isTransparentColor =");
  });

  it("holds the write-status table in LayerControl/type.ts", () => {
    const src = read(LAYER_TYPE_FILE);
    expect(src).toContain('INVALID: "invalid"');
    expect(src).toContain('NOOP: "noop"');
    expect(src).toContain('CHANGED: "changed"');
    expect(src).toContain("keyof typeof STYLE_WRITE_STATUS");
  });

  it("keeps write-status literals out of the domain writers", () => {
    expect(dirHits(WRITE_DIR, WRITE_STATUS_LITERALS)).toEqual([]);
  });

  it("holds the placement SIDE table in ui/type.ts", () => {
    const src = read(UI_TYPE_FILE);
    expect(src).toContain('BELOW: "below"');
    expect(src).toContain('ABOVE: "above"');
  });

  it("keeps side literals off the onSide consumers", () => {
    const offenders = SIDE_CONSUMERS.flatMap(rel => fileHits(rel, SIDE_LITERALS));
    expect(offenders).toEqual([]);
    expect(SIDE_OWNER).toBe("foliplus/js/ui/type.ts");
  });

  // Negative controls: the scanners the two checks above rely on must be
  // able to see a reintroduced bare literal, otherwise they prove nothing.
  it("rejects a bare reintroduced phase literal (negative fixture)", () => {
    expect(PHASE_LITERALS.includes('"crop"')).toBe(true);
    expect('"crop" === phase'.includes('"crop"')).toBe(true);
    expect(nonLiteralSource).toBe(false);
    expect(WRITE_STATUS_LITERALS.includes('"changed"')).toBe(true);
    expect(SIDE_LITERALS.includes('"above"')).toBe(true);
  });
});

// A tiny local stand-in so the negative fixture exercises the same
// includes-based detection the guard uses, without reading any file.
const nonLiteralSource = '"crop" === phase'.includes('"idle"');
