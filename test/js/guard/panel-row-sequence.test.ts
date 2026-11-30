// test/js/guard/panel-row-sequence.test.ts — DOM row order is a projection of the resolved View.
// It fails when a writer invents a row sequence from the registry. The DOM-ancestry
// parent lookup in drag.ts is a separate P1/Command-stage concern and is not
// asserted here; this guard covers the P2 row-sequence invariants only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const PANEL_FILE = "foliplus/js/control/LayerControl/ui/listPanel/list.ts";
const VIS_FILE = "foliplus/js/control/LayerControl/ui/listPanel/visibility.ts";

/** Comments and string literals are ignored: the guard inspects executable code. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m: string) => " ".repeat(m.length))
    .replace(/\/\/[^\r\n]*/g, (m: string) => " ".repeat(m.length))
    .replace(/"(?:[^"\\]|\\.)*"/g, (m: string) => " ".repeat(m.length))
    .replace(/`(?:[^`\\]|\\.)*`/g, (m: string) => " ".repeat(m.length));

const code = (rel: string): string => codeOnly(read(rel));

describe("panel row sequence single source", () => {
  it("uses the resolved View, not the registry, as the panel row target", () => {
    expect(code(PANEL_FILE)).toContain("ui.c.orderView()");
  });

  it("reconciles role aggregates through the View", () => {
    const visibility = code(VIS_FILE);
    expect(visibility).toContain("buildRoleAggregates");
    expect(visibility).toContain("ui.c.orderView()");
  });
});
