// test/js/guard/file-name-singular.test.ts — test module file names are
// singular: every word segment of a test file's stem (split on dots, hyphens
// and camelCase) must be a singular word. The scan walks the real test/js tree
// for *.test.ts. Browser/snippet probe scripts are data artifacts (snake_case
// role in file-name-case) and script/ tools are not this guard's scope: the
// singular rule for script/ and its mirrors is owned by the arg-parser rename
// workstream.
//
// The legacy plural names the s4w3-15 batch did not rename are exact entries
// in LEGACY_PLURAL with the reason they are still plural and a stale check: a
// renamed or deleted file fails here, so the table can only shrink. An
// unregistered plural test file name is RED. Injected names prove the
// predicate still catches a new *.labels.test.ts.
import { walkFiles } from "./kit/sourceScan.js";
import { existsSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TEST_DIR = resolve(ROOT, "test/js");

const relOf = (file: string): string => relative(ROOT, file).split(sep).join("/");

/** Singular words that end in "s" and are not plurals (status, series,
 *  analysis, canvas, ...). The suffix heuristic cannot tell a singular noun
 *  from a plural without a dictionary, so this exact set is the reviewed
 *  carve-out; adding a word here is a naming decision, not a rename. */
const SINGULAR_S: ReadonlySet<string> = new Set([
  "access",
  "address",
  "alias",
  "analysis",
  "axis",
  "basis",
  "bias",
  "bus",
  "campus",
  "canvas",
  "chassis",
  "class",
  "crisis",
  "crs",
  "css",
  "focus",
  "gas",
  "has",
  "is",
  "lens",
  "less",
  "means",
  "news",
  "pelias",
  "plus",
  "progress",
  "series",
  "species",
  "status",
  "success",
  "this",
  "was",
  "yes",
]);

/** Irregular plurals the suffix rule cannot see. "data" is deliberately absent:
 *  it is a mass noun, not a collection named in the plural. */
const IRREGULAR_PLURAL: ReadonlySet<string> = new Set([
  "alumni",
  "analyses",
  "axes",
  "bases",
  "cacti",
  "children",
  "criteria",
  "crises",
  "diagnoses",
  "dice",
  "feet",
  "foci",
  "fungi",
  "geese",
  "hypotheses",
  "indices",
  "leaves",
  "lice",
  "loci",
  "matrices",
  "media",
  "men",
  "mice",
  "nuclei",
  "oxen",
  "parentheses",
  "people",
  "phenomena",
  "quizzes",
  "radii",
  "stimuli",
  "syllabi",
  "teeth",
  "vertices",
  "women",
]);

const isPluralWord = (word: string): boolean => {
  if (IRREGULAR_PLURAL.has(word)) return true;
  if (SINGULAR_S.has(word)) return false;
  if (/(ss|us|is|os)$/.test(word)) return false;
  if (/(ies|ves|ses|xes|zes|ches|shes|oes)$/.test(word)) return true;
  return /([a-z])s$/.test(word);
};

/** Every word segment of a file stem: dots and hyphens split, camelCase splits
 *  too. "index.labels" -> ["index", "labels"]; "layerapi-facts-producer" ->
 *  ["layerapi", "facts", "producer"]. */
const wordsOf = (stem: string): string[] =>
  stem.split(/[.\-]/).flatMap(part =>
    part
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(" "),
  );

const stemOf = (rel: string): string => basename(rel).replace(/\.test\.ts$/, "");

const pluralWordsIn = (rel: string): string[] =>
  wordsOf(stemOf(rel)).filter(isPluralWord);

/** Exact legacy plural test file names outside the s4w3-15 seven-file batch.
 *  Each row is live debt: rename the file and delete its row (a stale row is
 *  RED). The rows are grouped by why the name is still plural. */
const LEGACY_PLURAL: Record<string, string> = {
  // Legacy plural aspect names outside the s4w3-15 seven-file batch.
  "test/js/control/ExportControl/crop.branches.test.ts":
    "legacy plural aspect name (branches) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/control/HeatmapControl/scan/extract.points.test.ts":
    "legacy plural aspect name (points) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/control/LayerControl/controller.exportFacts.test.ts":
    "legacy plural camelCase suffix (exportFacts) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/control/LayerControl/domain/filterCache.axes.test.ts":
    "legacy plural aspect name (axes) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/control/LayerControl/ui/style/index.defaults.test.ts":
    "legacy plural aspect name (defaults) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/core/layer/command/dispatch.rejections.test.ts":
    "legacy plural aspect name (rejections) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/core/layer/resolve/tree.branches.test.ts":
    "legacy plural aspect name (branches) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/core/layer/resolve/view.roles.test.ts":
    "legacy plural aspect name (roles) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/core/layer/runtime/derivedInvariants.test.ts":
    "legacy plural camelCase suffix (derivedInvariants) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/core/layer/runtime/layerSurface.capabilities.test.ts":
    "legacy plural aspect name (capabilities) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  // Legacy plural guard subjects outside the s4w3-15 seven-file batch.
  "test/js/guard/aggregate-funnel-writes.test.ts":
    "legacy plural guard subject (writes, operation count) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/asbuilt-claims.test.ts":
    "legacy plural guard subject (claims) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/derived-caches.test.ts":
    "legacy plural guard subject (caches) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/derived-field-write-points.test.ts":
    "legacy plural guard subject (points) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/geometry-read-points.test.ts":
    "legacy plural guard subject (points) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/layer-children-order-param.test.ts":
    "legacy plural guard subject (children) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/layerapi-facts-producer.test.ts":
    "legacy plural guard subject (facts) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/module-top-declarations.test.ts":
    "legacy plural guard subject (declarations) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  "test/js/guard/single-source-primitives.test.ts":
    "legacy plural guard subject (primitives) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  // Verb forms and one perf bench outside the batch.
  "test/js/control/LayerControl/ui/focus/index.hides.test.ts":
    "verb form (hides), not a plural noun; the suffix heuristic has no part-of-speech dictionary, so it is allowlisted rather than renamed",
  "test/js/core/layer/resolve/tree.reads.test.ts":
    "operation-count noun/verb form (reads), not a plural collection; allowlisted rather than renamed in this batch",
  "test/js/perf/layerReadCosts.bench.test.ts":
    "legacy plural camelCase name (layerReadCosts) outside the s4w3-15 seven-file batch; rename in a follow-up singular batch",
  // In-flight arg-parser rename owns this mirror; delete the row when it lands.
  "test/js/script/args.test.ts":
    "mirror of script/args.mjs; renamed to arg-parser.test.ts by the in-flight arg-parser PR (s4w3-14); delete this row when that PR lands (the stale check enforces it)",
};

const staleProblems = (table: Record<string, string>): string[] =>
  Object.entries(table).flatMap(([rel, reason]) => {
    const issues: string[] = [];
    if (!existsSync(resolve(ROOT, rel))) {
      issues.push(`${rel}: stale entry, file is gone`);
    } else if (pluralWordsIn(rel).length === 0) {
      issues.push(`${rel}: no longer plural, delete the legacy entry`);
    }
    if (reason.trim().length < 20) {
      issues.push(`${rel}: reason too thin to audit`);
    }
    return issues;
  });

describe("test file name singular", () => {
  it("scans the real test/js tree for *.test.ts", () => {
    const files = [...walkFiles(TEST_DIR, { extensions: [".test.ts"] })].map(relOf);
    expect(files.length, "test file scan must not be empty").toBeGreaterThan(800);
    expect(files).toContain("test/js/guard/file-name-singular.test.ts");
    const bad = files.filter(
      rel => pluralWordsIn(rel).length > 0 && !(rel in LEGACY_PLURAL),
    );
    expect(
      bad,
      "test file name must be singular or an exact LEGACY_PLURAL entry",
    ).toEqual([]);
  });

  it("legacy plural entries are still present and still plural", () => {
    expect(staleProblems(LEGACY_PLURAL)).toEqual([]);
  });

  it("the predicate catches injected plural names and accepts singular ones", () => {
    // Injected RED: the plural forms the s4w3-15 batch renamed must be caught
    // if reintroduced, and a synthetic *.labels.test.ts must be caught too.
    const injected = [
      "test/js/guard/index.labels.test.ts",
      "test/js/guard/labels.test.ts",
      "test/js/guard/config-contract-keys.test.ts",
      "test/js/guard/decision-records.test.ts",
      "test/js/guard/declared-present-options.test.ts",
      "test/js/guard/tracked-ignored-files.test.ts",
      "test/js/core/layer/command/apply.properties.test.ts",
      "test/js/ui/slider/index.labels.test.ts",
      "test/js/control/LayerControl/ui/style/index.labels.test.ts",
    ];
    const violations = injected.filter(
      rel => pluralWordsIn(rel).length > 0 && !(rel in LEGACY_PLURAL),
    );
    expect(violations).toEqual(injected);
    // Counter-proof: singular names, acronyms, and legitimately singular
    // words ending in "s" are not flagged.
    expect(pluralWordsIn("test/js/guard/file-name-singular.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/guard/index.label.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/core/layer/command/apply.property.test.ts")).toEqual(
      [],
    );
    expect(pluralWordsIn("test/js/guard/config-contract-key.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/guard/decision-record.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/guard/declared-present-option.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/guard/tracked-ignored-file.test.ts")).toEqual([]);
    expect(pluralWordsIn("test/js/core/geocode/pelias.test.ts")).toEqual([]);
    expect(
      pluralWordsIn("test/js/control/SearchControl/logic/search.crs.test.ts"),
    ).toEqual([]);
    expect(
      pluralWordsIn("test/js/core/leaflet/markerIcon/index.chassis.test.ts"),
    ).toEqual([]);
    expect(
      pluralWordsIn("test/js/control/HeatmapControl/render/canvas.test.ts"),
    ).toEqual([]);
    // The irregular and camelCase rules are live too.
    expect(pluralWordsIn("test/js/guard/derivedInvariants.test.ts")).toEqual([
      "invariants",
    ]);
    expect(pluralWordsIn("test/js/guard/layer-children-order-param.test.ts")).toEqual([
      "children",
    ]);
    expect(pluralWordsIn("test/js/guard/derived-field-write-points.test.ts")).toEqual([
      "points",
    ]);
  });
});
