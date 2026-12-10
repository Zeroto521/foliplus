// test/js/guard/panel-row-sequence.test.ts — DOM row order is a projection of the resolved View.
// It fails when a writer invents a row sequence from the registry. The DOM-ancestry
// parent lookup in drag.ts is a separate P1/Command-stage concern and is not
// asserted here; this guard covers the P2 row-sequence invariants only.
import { codeOnlyLiterals } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const PANEL_FILE = "foliplus/js/control/LayerControl/ui/listPanel/list.ts";
const VIS_FILE = "foliplus/js/control/LayerControl/ui/listPanel/visibility.ts";

const code = (rel: string): string => codeOnlyLiterals(read(rel));

/** Row-sequence problems for one pair of panel sources. */
const rowSequenceProblems = (panelCode: string, visibilityCode: string): string[] => {
  const problems: string[] = [];
  if (!panelCode.includes("ui.c.orderView()")) {
    problems.push("panel row target is not the resolved View");
  }
  // The resolved View is the only aggregate producer: the reader must not
  // rebuild a table, and it must read the View.
  if (/buildRoleAggregates\s*\(/.test(visibilityCode)) {
    problems.push("control rebuilds role aggregates");
  }
  if (!/orderView\?\.\(\)/.test(visibilityCode)) {
    problems.push("visibility does not read the View");
  }
  return problems;
};

describe("panel row sequence single source", () => {
  it("uses the resolved View, not the registry, as the panel row target", () => {
    expect(rowSequenceProblems(code(PANEL_FILE), code(VIS_FILE))).toEqual([]);
  });

  it("flags a registry-backed row sequence and a rebuilt table (RED)", () => {
    expect(
      rowSequenceProblems(
        "ui.registry.rows()",
        "buildRoleAggregates(); ui.c?.orderView?.();",
      ),
    ).toEqual([
      "panel row target is not the resolved View",
      "control rebuilds role aggregates",
    ]);
    expect(rowSequenceProblems("ui.c.orderView()", "ui.registry.rows();")).toEqual([
      "visibility does not read the View",
    ]);
    expect(
      rowSequenceProblems(
        "ui.c.orderView()",
        "const t = buildRoleAggregates(ui.c?.orderView?.(), f);",
      ),
    ).toEqual(["control rebuilds role aggregates"]);
  });
});
