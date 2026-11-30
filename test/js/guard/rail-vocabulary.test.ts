// test/js/guard/rail-vocabulary — rail row/state/event/attribute literals stay in railVocabulary.ts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const RAIL_DIR = join(ROOT, "foliplus/js/control/LayerControl/ui/listPanel");
const RAIL_STATE = "foliplus/js/control/LayerControl/ui/listPanel/railState.ts";
/** The vocabulary module owns these literals; every other rail module consumes it. */
const VOCAB_OWNER = "railVocabulary.ts";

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

/** Every rail-related module in the listPanel directory, recursively. A module
 *  is rail-related if its name says so or it imports the rail vocabulary. */
const listRailSources = (): { rel: string; src: string }[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".ts")) out.push(p);
    }
  };
  walk(RAIL_DIR);
  return out
    .filter(file => basename(file) !== VOCAB_OWNER)
    .map(file => ({
      rel: relative(ROOT, file).replace(/\\/g, "/"),
      src: readFileSync(file, "utf8"),
    }))
    .filter(
      ({ rel, src }) =>
        /rail/i.test(basename(rel)) ||
        /rolesWithHeader/i.test(basename(rel)) ||
        /from\s+["'`]\.\/railVocabulary\.js/.test(src),
    );
};

const scanRailVocabulary = (sources: { rel: string; src: string }[]): string[] => {
  const violations: string[] = [];
  for (const { rel, src } of sources) {
    stripComments(src)
      .split("\n")
      .forEach((line, index) => {
        for (const word of FORBIDDEN) {
          const quoted = new RegExp(`["'\x60]${word}["'\x60]`);
          if (quoted.test(line)) {
            violations.push(`${rel}:${index + 1}: bare "${word}" literal`);
          }
        }
        if (/["'\x60]data-foliplus-[^"'\x60]+["'\x60]/.test(line)) {
          violations.push(`${rel}:${index + 1}: bare data-foliplus-* attribute`);
        }
      });
  }
  return violations;
};

describe("rail vocabulary guard", () => {
  it("has exactly one rolesWithHeader definition", () => {
    const definitions = listRailSources().filter(({ src }) =>
      /\bconst\s+rolesWithHeader\s*=/.test(stripComments(src)),
    );
    expect(definitions.map(source => source.rel)).toEqual([
      "foliplus/js/control/LayerControl/ui/listPanel/rolesWithHeader.ts",
    ]);
  });

  it("keeps every rail module on shared constants and derived unions", () => {
    const sources = listRailSources();
    expect(sources.map(s => s.rel)).toContain(RAIL_STATE);
    // Directory-level, not a single file: cursor.ts imports ROW_KIND and must
    // be covered too, and a future railAdapter.ts is picked up by its name.
    expect(sources.length).toBeGreaterThan(1);
    expect(scanRailVocabulary(sources)).toEqual([]);
    const source = sources.find(s => s.rel === RAIL_STATE)!.src;
    expect(source).toContain("kind: RowKind");
    expect(source).toContain("typeof RAIL_EVENT.POINTER_OVER");
    expect(source).toContain("state.dropTarget?.allowed");
    expect(source).toContain("RAIL_DROP_STATE.SOURCE");
  });

  it("keeps one case label per event in the reducer switch", () => {
    // Union resolutions and hand merges can leave a second, unreachable
    // case branch (ESLint has no-duplicate-case off for this repo). A stale
    // branch silently shadows the live handler, so pin one label per event.
    const source = readFileSync(join(ROOT, RAIL_STATE), "utf8");
    const labels = [...source.matchAll(/case\s+(RAIL_EVENT\.\w+)\s*:/g)].map(
      match => match[1],
    );
    expect(labels.length).toBeGreaterThan(0);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("rejects a bare-literal negative fixture in a sibling rail module", () => {
    const sibling = `foliplus/js/control/LayerControl/ui/listPanel/railAdapter.probe.ts`;
    const fixture = [
      `type RowKind = "role" | "layer" | "folder" | "group" | "child";`,
      `type Event = "pointer-over" | "focus-row";`,
      `type Interaction = "rest" | "drag-source";`,
      `type Fold = "collapsed";`,
      `type Occupant = "absent";`,
      `type Zone = "before" | "inside";`,
      `const attribute = "data-foliplus-drop";`,
    ].join("\n");
    const violations = scanRailVocabulary([{ rel: sibling, src: fixture }]);
    expect(violations).toContain(`${sibling}:1: bare "child" literal`);
    expect(violations).toContain(`${sibling}:2: bare "pointer-over" literal`);
    expect(violations).toContain(`${sibling}:3: bare "rest" literal`);
    expect(violations).toContain(`${sibling}:7: bare data-foliplus-* attribute`);
  });
});
