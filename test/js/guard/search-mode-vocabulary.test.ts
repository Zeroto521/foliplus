// SearchControl mode words have one JS/Python source; bare coord/addr/layer literals in mode contexts are a regression.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const WORD = "(?:coord|addr|layer)";
// Either a mode-bearing token followed by a quoted word on the same statement,
// or a quoted word followed by one. Covers mode/type assignments, setMode,
// history record/render calls and data-mode selectors.
const CONTEXT = [
  "(?:\\bmode\\b|\\btype\\b|setMode|renderHistory|recordHistorySearch|data-mode)[^\\n;]*[\"']",
  WORD,
  "[\"']|[\"']",
  WORD,
  "[\"'][^\\n;]*(?:\\bmode\\b|\\btype\\b|setMode|renderHistory|recordHistorySearch)",
].join("");

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const hasBareLiteral = (src: string): boolean =>
  new RegExp(CONTEXT).test(stripComments(src));

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(ts|js)$/.test(entry.name)) yield full;
  }
}

const rel = (file: string): string => relative(ROOT, file).replace(/\\/g, "/");

const SCAN_ROOTS = [
  "foliplus/js/control/SearchControl",
  "test/js/control/SearchControl",
  "test/js/browser/SearchControl",
  "test/js/snippet/SearchControl",
];

describe("SearchControl mode vocabulary guard", () => {
  it("keeps the single source object and its derived union intact", () => {
    const src = readFileSync(
      resolve(ROOT, "foliplus/js/control/SearchControl/const.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /const SEARCH_MODE = \{\s*ADDR: "addr",\s*COORD: "coord",\s*LAYER: "layer",?\s*\} as const;/,
    );
    expect(src).toMatch(
      /type SearchMode = \(typeof SEARCH_MODE\)\[keyof typeof SEARCH_MODE\];/,
    );
    expect(src).toMatch(/export type \{ SearchMode, SearchSource \};/);
  });

  it("mirrors the words from Python Literal instead of spelling defaults twice", () => {
    const src = readFileSync(
      resolve(ROOT, "foliplus/control/SearchControl.py"),
      "utf8",
    );
    expect(src).toMatch(/MODE_COORD, MODE_ADDR, MODE_LAYER = get_args\(MODE\)/);
    expect(src).toMatch(/DEFAULT_MODE = MODE_COORD/);
    expect(src).toMatch(/mode: MODE = DEFAULT_MODE,/);
    expect(src).not.toMatch(/mode: MODE = "coord"/);
  });

  it("finds no bare mode words in production, unit tests or browser snippets", () => {
    const hits: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of walk(resolve(ROOT, root))) {
        const path = rel(file);
        const src = readFileSync(file, "utf8");
        // The definition file is pinned by the first test; the definition test
        // is the one place where literal values are the subject under test.
        if (path === "foliplus/js/control/SearchControl/const.ts") continue;
        if (path === "test/js/control/SearchControl/const.test.ts") {
          for (const line of src.split("\n")) {
            if (WORD && new RegExp(["[\"']", WORD, "[\"']"].join("")).test(line)) {
              if (!/CONST\.SEARCH_MODE\.[A-Z]+\)\.toBe\(/.test(line)) {
                hits.push([path, ": ", line.trim()].join(""));
              }
            }
          }
          continue;
        }
        for (const line of src.split("\n")) {
          if (hasBareLiteral(line)) hits.push([path, ": ", line.trim()].join(""));
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("goes RED when a constant is replaced by its literal (negative control)", () => {
    expect(hasBareLiteral('ctrl.mode = "coord";')).toBe(true);
    expect(hasBareLiteral('type: "addr",')).toBe(true);
    expect(hasBareLiteral('setMode("layer")')).toBe(true);
    expect(hasBareLiteral('mode: "coord" === ctrl.mode')).toBe(true);
    expect(hasBareLiteral("ctrl.mode = SEARCH_MODE.COORD;")).toBe(false);
    expect(hasBareLiteral("type: SEARCH_MODE.ADDR,")).toBe(false);
  });
});
