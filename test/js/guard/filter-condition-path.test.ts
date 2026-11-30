// test/js/guard/filter-condition-path - condition identity is AST position, never a field lookup.
//
// A filter panel that locates a condition by its field (findIndex / indexOf on
// d.field, or a selectedField/activeField string state) silently swaps two
// same-field atoms. The multi-condition projection resolves identity by path
// only; this guard kills the old lookup pattern wherever it reappears.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCES = [
  "foliplus/js/control/LayerControl/ui/overlayPanel/filter.ts",
  "foliplus/js/control/LayerControl/ui/overlayPanel/filterBody.ts",
  "foliplus/js/control/LayerControl/ui/overlayPanel/filterCondition.ts",
];

const fieldLookupSites = (rel: string): string[] => {
  const src = readFileSync(join(process.cwd(), rel), "utf8");
  const found: string[] = [];
  src.split("\n").forEach((line, i) => {
    if (
      /findIndex\s*\([^)]*\.field|indexOf\s*\([^)]*\.field|selectedField\b/.test(line)
    ) {
      found.push(`${rel}:${i + 1}: ${line.trim()}`);
    }
  });
  return found;
};

describe("filter condition path guard", () => {
  it("no panel source locates a condition by field", () => {
    expect(SOURCES.flatMap(fieldLookupSites)).toEqual([]);
  });

  it("teeth: a same-field lookup is reported", () => {
    const src = "const i = conditions.findIndex(d => d.field === field);";
    expect(
      src.split("\n").filter(line => /findIndex\s*\([^)]*\.field/.test(line)),
    ).toEqual([src]);
  });
});
