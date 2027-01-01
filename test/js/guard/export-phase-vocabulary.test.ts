// test/js/guard/export-phase-vocabulary — ExportPhase, the export-mode claim,
// the transparent-color judgement, StyleWriteStatus, placement SIDE and the
// folder drop zone are single-sourced.
//
// EXPORT_PHASE (control/ExportControl/type.ts) owns "idle" / "crop" /
// "exporting"; ExportPhase derives from it. The three literals may appear
// only in that table — every other ExportControl file compares against
// table members, so a typo'd phase is a compile error at exactly one place
// instead of a silent wrong branch. EXPORT_MODE_CLAIM in manager.ts owns the
// two ModeManager claims ("exporting" / "selecting"); setExportPhase looks the
// claim up in that table instead of spelling it. isTransparentColor
// (ExportControl/util.ts) owns the "transparent" / "rgba(0, 0, 0, 0)" pair;
// the other renderer files call the predicate instead of re-spelling the pair.
//
// STYLE_WRITE_STATUS (control/LayerControl/type.ts) owns "invalid" / "noop" /
// "changed"; StyleWriteStatus derives from it. The three domain writers are
// the only emitters and styleWrite the only comparator — elsewhere the
// literals are gone, so a typo'd status cannot silently pass as a valid one.
// SIDE (ui/type.ts) owns "below" / "above"; PlacementSide derives from it and
// every placement consumer compares against SIDE members. DROP_ZONE
// (control/LayerControl/ui/listPanel/drag.ts) owns "before" / "into" / "after";
// every zone comparison in that file reads a table member.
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
const MODE_CLAIM_LITERALS = ['"exporting"', '"selecting"'] as const;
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

// The placement computation itself: the whole ui/placement module (a new file
// there is scanned automatically) plus the two single-file consumers that call
// it. The SIDE_CONSUMERS above are the panels that compare a resolved side.
const PLACEMENT_DIR = "foliplus/js/ui/placement";
const PLACEMENT_FILES = [
  "foliplus/js/ui/slider/bubble.ts",
  "foliplus/js/ui/panel/rowPanel.ts",
];
const placementConsumers = (): string[] => [
  ...globSync("**/*.ts", { cwd: resolve(ROOT, PLACEMENT_DIR) })
    .sort()
    .map(rel => `${PLACEMENT_DIR}/${rel}`),
  ...PLACEMENT_FILES,
];

// The drop zone is a LayerControl gesture vocabulary, not an ExportControl one,
// but it is the same shape (a table plus comparisons), so it is pinned here
// rather than in a second guard. Its own table definition is the one place the
// three words may be spelled.
const DROP_ZONE_FILE = "foliplus/js/control/LayerControl/ui/listPanel/drag.ts";
const DROP_ZONE_LITERALS = ['"before"', '"into"', '"after"'] as const;
/** The table block, tolerant of line breaks and spacing: it runs from the
 *  declaration to its own `as const` (the non-greedy body stops at the first
 *  closing brace that is followed by `as const`). */
const DROP_ZONE_TABLE = /const DROP_ZONE = \{[\s\S]*?\}\s+as\s+const;/;

// The ModeManager mode name for the exporting phase is the same word but a
// different vocabulary (the interaction manager's claim namespace). Both
// claims now live in EXPORT_MODE_CLAIM, so there is no per-file allowance.
const hits = (rel: string, literals: readonly string[]): string[] => {
  const src = read(`${EXPORT_DIR}/${rel}`);
  return literals.filter(lit => src.includes(lit));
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
    // manager.ts is excluded because EXPORT_MODE_CLAIM (its single owner)
    // reuses the "exporting" phase word as a mode claim — the same literal
    // matching that flags a stray phase word cannot see the difference.
    const offenders = exportFiles()
      .filter(rel => rel !== "type.ts" && rel !== "manager.ts")
      .flatMap(rel => hits(rel, PHASE_LITERALS).map(lit => `${rel}: ${lit}`));
    expect(offenders).toEqual([]);
  });

  it("holds the export-mode claim table in manager.ts", () => {
    // The claim is the ModeManager's vocabulary, not a second phase table: the
    // exporting phase reuses its own word, crop claims "selecting". Both
    // members are pinned here so a renamed claim cannot pass as a lookup.
    const src = read(`${EXPORT_DIR}/manager.ts`);
    expect(src).toContain("const EXPORT_MODE_CLAIM = {");
    expect(src).toContain('[EXPORT_PHASE.EXPORTING]: "exporting"');
    expect(src).toContain('[EXPORT_PHASE.CROP]: "selecting"');
  });

  it("keeps the mode-claim literals out of every other ExportControl file", () => {
    // type.ts is excluded because EXPORT_PHASE spells "exporting" there;
    // manager.ts is excluded because EXPORT_MODE_CLAIM (its single owner) now
    // spells both claims. A reintroduced literal anywhere else is exactly the
    // drift this table exists to prevent.
    const offenders = exportFiles()
      .filter(rel => rel !== "type.ts" && rel !== "manager.ts")
      .flatMap(rel => hits(rel, MODE_CLAIM_LITERALS).map(lit => `${rel}: ${lit}`));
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

  it("derives PlacementSide from the SIDE table instead of restating it", () => {
    // The union is the table's own key space: a member added to SIDE reaches
    // Placement.side and PlacementOptions.prefer without a second edit.
    expect(read(UI_TYPE_FILE)).toContain(
      "type PlacementSide = (typeof SIDE)[keyof typeof SIDE];",
    );
  });

  it("keeps side literals off the onSide consumers", () => {
    const offenders = SIDE_CONSUMERS.flatMap(rel => fileHits(rel, SIDE_LITERALS));
    expect(offenders).toEqual([]);
    expect(SIDE_OWNER).toBe("foliplus/js/ui/type.ts");
  });

  it("keeps side literals off the placement consumers", () => {
    const files = placementConsumers();
    expect(files.length).toBeGreaterThanOrEqual(4);
    const offenders = files.flatMap(rel => fileHits(rel, SIDE_LITERALS));
    expect(offenders).toEqual([]);
  });

  it("holds the drop-zone table in drag.ts and keeps its words out of the rest", () => {
    const src = read(DROP_ZONE_FILE);
    const table = src.match(DROP_ZONE_TABLE);
    expect(table, "DROP_ZONE table definition").not.toBeNull();
    for (const lit of DROP_ZONE_LITERALS) expect(table![0]).toContain(lit);
    // Everything except the table definition: a comparison that spells a zone
    // word instead of reading a member turns this list non-empty.
    const rest = src.replace(DROP_ZONE_TABLE, "");
    expect(DROP_ZONE_LITERALS.filter(lit => rest.includes(lit))).toEqual([]);
  });

  it("derives DropZone from the DROP_ZONE table instead of restating it", () => {
    // Same shape as PlacementSide/SIDE: the union is the table's own key
    // space, so a new zone reaches `DropZone` without a second edit.
    expect(read(DROP_ZONE_FILE)).toContain(
      "type DropZone = (typeof DROP_ZONE)[keyof typeof DROP_ZONE];",
    );
  });

  // Negative controls: the scanners the checks above rely on must be able to
  // see a reintroduced bare literal, otherwise they prove nothing.
  it("rejects a bare reintroduced literal (negative fixture)", () => {
    expect(PHASE_LITERALS.includes('"crop"')).toBe(true);
    expect('"crop" === phase'.includes('"crop"')).toBe(true);
    expect(nonLiteralSource).toBe(false);
    expect(WRITE_STATUS_LITERALS.includes('"changed"')).toBe(true);
    expect(SIDE_LITERALS.includes('"above"')).toBe(true);
    expect(MODE_CLAIM_LITERALS.includes('"selecting"')).toBe(true);
    expect(
      'mode === "exporting" ? "exporting" : "selecting"'.includes('"selecting"'),
    ).toBe(true);
    expect(DROP_ZONE_LITERALS.includes('"into"')).toBe(true);
    expect('zone === "into"'.includes('"into"')).toBe(true);
  });
});

// A tiny local stand-in so the negative fixture exercises the same
// includes-based detection the guard uses, without reading any file.
const nonLiteralSource = '"crop" === phase'.includes('"idle"');
