// test/js/guard/rail-vocabulary — rail row/state/event/attribute literals stay in railVocabulary.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = join(
  process.cwd(),
  "foliplus/js/control/LayerControl/ui/listPanel/railState.ts",
);

const FORBIDDEN = [
  "role",
  "layer",
  "folder",
  "group",
  "child",
  "pointer-over",
  "pointer-out",
  "focus-row",
  "blur-row",
  "focus-panel",
  "blur-panel",
  "drag-start",
  "drag-over",
  "drag-clear",
  "drag-end",
  "panel-open",
  "panel-close",
  "set-fold",
  "rest",
  "hover",
  "focus",
  "drag-source",
  "drop-valid",
  "drop-invalid",
  "hidden",
  "none",
  "expanded",
  "collapsed",
  "absent",
  "shown",
  "before",
  "inside",
  "after",
] as const;

const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, match => match.replace(/[^\r\n]/g, " "));

const scanRailVocabulary = (source: string): string[] => {
  const violations: string[] = [];
  const lines = stripComments(source).split("\n");
  lines.forEach((line, index) => {
    for (const word of FORBIDDEN) {
      const quoted = new RegExp(`["'\x60]${word}["'\x60]`);
      if (quoted.test(line)) {
        violations.push(`${index + 1}: bare "${word}" literal`);
      }
    }
    if (/["'\x60]data-foliplus-[^"'\x60]+["'\x60]/.test(line)) {
      violations.push(`${index + 1}: bare data-foliplus-* attribute`);
    }
  });
  return violations;
};

describe("rail vocabulary guard", () => {
  it("keeps railState.ts on the shared constants and derived unions", () => {
    const source = readFileSync(SOURCE, "utf8");
    expect(scanRailVocabulary(source)).toEqual([]);
    expect(source).toContain("kind: RowKind");
    expect(source).toContain("typeof RAIL_EVENT.POINTER_OVER");
    expect(source).toContain("state.dropTarget?.allowed");
  });

  it("rejects a bare-literal negative fixture", () => {
    const fixture = [
      'type RowKind = "role" | "layer" | "folder" | "group" | "child";',
      'type Event = "pointer-over" | "focus-row";',
      'type Interaction = "rest" | "drag-source";',
      'type Fold = "collapsed";',
      'type Occupant = "absent";',
      'type Zone = "before" | "inside";',
      'const attribute = "data-foliplus-drop";',
    ].join("\n");
    const violations = scanRailVocabulary(fixture);
    expect(violations).toContain('1: bare "child" literal');
    expect(violations).toContain('2: bare "pointer-over" literal');
    expect(violations).toContain('3: bare "rest" literal');
    expect(violations).toContain("7: bare data-foliplus-* attribute");
  });
});
