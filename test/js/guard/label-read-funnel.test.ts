// test/js/guard/label-read-funnel — the label config merge and the delegated provider-key translation have ONE home in core/layer/resolve/dimension/label.
//
// The core seam moved both out of the style panel/controller: getStyle, the label
// manager and the panel descriptor all read the core seam, so the public
// snapshot and the panel cannot disagree. This guard fails when a second
// translation table (the `key: "label…"` shape the controller used to hold)
// reappears in production code.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const ADAPTER = "core/layer/resolve/dimension/label.ts";
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(
      file,
      "utf8",
    ).replace(/\r\n/g, "\n");
  }
  return out;
};

/** Drop full-line comments: a prose mention is not a translation table. */
const codeLines = (source: string): string[] =>
  source.split("\n").filter(line => {
    const trimmed = line.trimStart();
    return !trimmed.startsWith("//") && !trimmed.startsWith("*");
  });

/** The provider keys the core seam owns. */
const LABEL_PROVIDER_KEYS = [
  "labelShow",
  "labelColor",
  "labelSize",
  "labelFormat",
  "labelCollide",
] as const;

/** A provider key used as an object key with a string value: the compact
 *  Record mapping shape the old controller tables also used. A typed field
 *  (`labelShow?: boolean;`) or a handler entry has no string value and is not
 *  a translation table. */
const LABEL_KEY_MAPPING_RE = new RegExp(
  `\\b(?:${LABEL_PROVIDER_KEYS.join("|")})\\s*:\\s*["']`,
);
/** A provider key written as a quoted object key: `"labelShow": ...`. */
const LABEL_KEY_QUOTED_RE = new RegExp(
  `["'](?:${LABEL_PROVIDER_KEYS.join("|")})["']\\s*:`,
);

/** The two table shapes the guard rejects outside the adapter: the legacy
 *  `key: "label…"` entry and the compact `{labelShow: "show"}` Record mapping
 *  (the shape the first version of this guard missed). */
const isTranslationTableLine = (line: string): boolean =>
  /^\s*key:\s*"label/.test(line) ||
  LABEL_KEY_MAPPING_RE.test(line) ||
  LABEL_KEY_QUOTED_RE.test(line);

describe("label read funnel", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(200);
    expect(stems).toContain(ADAPTER);
  });

  it("the core seam owns the merge and the one provider-key table", () => {
    const src = files[ADAPTER]!;
    expect(src).toContain("export { labelOf, labelPatch, labelPatchFromProvider }");
    expect(src).toContain("labelPatchFromProvider");
    for (const key of [
      "labelShow",
      "labelColor",
      "labelSize",
      "labelFormat",
      "labelCollide",
    ]) {
      expect(src).toContain(key);
    }
  });

  it("no other production module translates a label provider key", () => {
    const offenders = stems.filter(dir => {
      if (dir === ADAPTER) return false;
      return codeLines(files[dir]!).some(isTranslationTableLine);
    });
    expect(
      offenders,
      `label provider keys are translated only in ${ADAPTER}; move the mapping there instead of adding a second table: ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  it("teeth: a compact Record mapping is a second translation table", () => {
    const src = 'const map = { labelShow: "show", labelColor: "color" };';
    expect(codeLines(src).some(isTranslationTableLine)).toBe(true);
  });

  it('teeth: the legacy key: "label…" entry is still caught', () => {
    const src = ["const table = {", '  key: "labelShow",', "};"].join("\n");
    expect(codeLines(src).some(isTranslationTableLine)).toBe(true);
  });

  it("teeth: a quoted provider key with a string value is also caught", () => {
    const src = 'const map = { "labelShow": "show", "labelColor": "color" };';
    expect(codeLines(src).some(isTranslationTableLine)).toBe(true);
  });

  it("teeth: a typed field or a handler entry is not a translation table", () => {
    const src = [
      "  labelShow?: boolean;",
      "  labelShow: (v: boolean) => void;",
      "  labelShow: values.labelShow,",
    ].join("\n");
    expect(codeLines(src).some(isTranslationTableLine)).toBe(false);
  });

  it("getStyle reads the label seam and never overlays a provider on it", () => {
    const styleQuery = files["control/LayerControl/domain/styleQuery.ts"]!;
    expect(styleQuery).toContain("labelOf().resolveConfig(id)");
    // The provider overlay was the second priority chain: a delegated
    // component's own fields must not override the dimension value.
    expect(styleQuery).not.toContain("labelFromProvider");
    // The old hand-written field list would silently re-derive the merge.
    expect(styleQuery).not.toContain("const label = this.label.getConfig(id);");
  });
});
