// test/js/guard/label-read-funnel — the label config merge and the delegated provider-key translation have ONE home in core/layer/resolve/dimension/label.
//
// D1 moved both out of the style panel/controller: getStyle, the label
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

describe("label read funnel", () => {
  const files = sources();
  const stems = Object.keys(files);

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(200);
    expect(stems).toContain(ADAPTER);
  });

  it("the core seam owns both merges and every provider key", () => {
    const src = files[ADAPTER]!;
    expect(src).toContain("export { labelOf, labelFromProvider, labelPatch };");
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
      return codeLines(files[dir]!).some(line => /^\s*key:\s*"label/.test(line));
    });
    expect(
      offenders,
      `label provider keys are translated only in ${ADAPTER}; move the mapping there instead of adding a second table: ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  it("getStyle reads the label seam instead of assembling label fields by hand", () => {
    const controller = files["control/LayerControl/controller.ts"]!;
    expect(controller).toContain("labelFromProvider(labelRes, values)");
    // The old hand-written field list would silently re-derive the merge.
    expect(controller).not.toContain("const label = this.label.getConfig(id);");
  });
});
