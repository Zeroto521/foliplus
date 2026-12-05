// test/js/guard/geometry-read-points — pin the listed layout-read sites so a per-item read cannot creep in.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "#script/check/source-scan.mjs";

const ROOT = resolve(".");
const RECT = "getBoundingClientRect()";
// A layout read is not only a rect: width probes and computed styles are
// equally capable of forcing layout. Count every read token a pinned function
// may perform, so a new per-item read cannot hide behind a different API.
const READ_TOKENS = [
  RECT,
  ".clientWidth",
  ".scrollWidth",
  "getComputedStyle(",
] as const;

type Rule = { file: string; fn: string; expected: number; why: string };

// Every entry is one point from the geometry-read audit: the count is the
// number of layout reads the function may perform, independent of how many
// rows / labels / chips it is called with. Comments are stripped with the
// shared scanner so a prose mention never counts.
const RULES: Rule[] = [
  {
    file: "foliplus/js/ui/slider/index.ts",
    fn: "measureValuesFit",
    expected: 3,
    why: "one clientWidth plus two label rects per render pass",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    fn: "showBubble",
    expected: 1,
    why: "one anchor rect per bubble show",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    fn: "measureCurrentFit",
    expected: 5,
    why: "one row rect, one computed gap, two end rects and one scrollWidth per render",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    fn: "updateBubbles",
    expected: 1,
    why: "one coalesced rect read per frame",
  },
  {
    file: "foliplus/js/control/MeasureControl/collision.ts",
    fn: "mapProjector",
    expected: 2,
    why: "one cached container rect plus one chip rect per box",
  },
  {
    file: "foliplus/js/control/MeasureControl/collision.ts",
    fn: "placeLabels",
    expected: 0,
    why: "the planner reads boxes only through the injected projector",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
    fn: "dropsAfter",
    expected: 1,
    why: "one row rect decides before/after",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
    fn: "folderDropZone",
    expected: 1,
    why: "one folder-row rect decides the drop third",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
    fn: "blockEntryBefore",
    expected: 1,
    why: "one rect per candidate row with an early exit",
  },
];

type Range = { start: number; end: number };

/** Definition body of fn, found by paren + brace depth after its parameter list. */
const functionRange = (code: string, fn: string): Range | undefined => {
  const re = new RegExp(`\\b${fn}\\s*=?\\s*\\(`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const paren = m.index + m[0].length - 1;
    let depth = 0;
    let after = -1;
    for (let k = paren; k < code.length; k += 1) {
      if (code[k] === "(") depth += 1;
      else if (code[k] === ")") {
        depth -= 1;
        if (depth === 0) {
          after = k;
          break;
        }
      }
    }
    if (after < 0) continue;
    const open = code.indexOf("{", after);
    if (open < 0 || open - after > 200) continue;
    if (code.slice(after + 1, open).includes(";")) continue;
    depth = 0;
    for (let k = open; k < code.length; k += 1) {
      if (code[k] === "{") depth += 1;
      else if (code[k] === "}") {
        depth -= 1;
        if (depth === 0) return { start: m.index, end: k };
      }
    }
  }
  return undefined;
};

const load = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of new Set(RULES.map(rule => rule.file))) {
    out[file] = stripComments(readFileSync(join(ROOT, file), "utf8"));
  }
  return out;
};

const violations = (sources: Record<string, string>): string[] => {
  const hits: string[] = [];
  for (const rule of RULES) {
    const code = sources[rule.file];
    const range = functionRange(code, rule.fn);
    if (!range) {
      hits.push(`${rule.file}: missing function ${rule.fn}`);
      continue;
    }
    const body = code.slice(range.start, range.end);
    const counts = READ_TOKENS.map(token => ({
      token,
      count: body.split(token).length - 1,
    }));
    const actual = counts.reduce((sum, c) => sum + c.count, 0);
    if (actual !== rule.expected) {
      const detail = counts
        .filter(c => c.count > 0)
        .map(c => `${c.token}=${c.count}`)
        .join(" ");
      hits.push(
        `${rule.file} ${rule.fn}: ${actual} layout reads (${detail}), expected ${rule.expected} — ${rule.why}`,
      );
    }
  }
  return hits;
};

describe("listed geometry-read sites", () => {
  it("keeps every listed function at its pinned read count", () => {
    expect(violations(load()), "a layout read escaped its pinned site").toEqual([]);
  });

  it("goes RED when a width probe hides the extra layout read", () => {
    const sources = load();
    const code = sources["foliplus/js/ui/slider/index.ts"];
    const range = functionRange(code, "measureValuesFit")!;
    sources["foliplus/js/ui/slider/index.ts"] =
      `${code.slice(0, range.end)} void (0).clientWidth;${code.slice(range.end)}`;
    expect(
      violations(sources).some(hit => hit.includes("measureValuesFit: ")),
      "a clientWidth read must count like a rect read",
    ).toBe(true);
  });
  for (const rule of RULES) {
    it(`goes RED when ${rule.fn} gains a layout read`, () => {
      const sources = load();
      const code = sources[rule.file];
      const range = functionRange(code, rule.fn)!;
      sources[rule.file] =
        `${code.slice(0, range.end)} void (0).${RECT};${code.slice(range.end)}`;
      expect(
        violations(sources).some(hit => hit.includes(`${rule.fn}: `)),
        `${rule.file} ${rule.fn}`,
      ).toBe(true);
    });
  }
});
