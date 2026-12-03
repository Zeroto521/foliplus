// test/js/guard/provenance-vocabulary — provenance words must be the single author/declared/intent vocabulary.
//
// The repo uses one three-word family for where a value came from: author
// (folium drawing facts / built-in defaults), declared (`foliplus={...}`
// read-time defaults), intent (user panel choices), plus `none` as the unset
// sentinel. A second spelling (`user` in a provenance-bearing name/value,
// `declaration` as a provenance value) silently forks the vocabulary: readers
// cannot tell which side owns a value, and a future migration has two paths.
// This guard scans every production .ts module plus the browser/snippet .js
// call sites, and fails on a provenance-shaped identifier or quoted value that
// still uses a retired spelling. The retired words are legal in ordinary prose
// (a "user action" is still a user action), so comments are stripped first and
// only identifier/value-shaped occurrences are checked.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SNIPPET_ROOT = join(ROOT, "test", "js", "snippet");
const BROWSER_ROOT = join(ROOT, "test", "js", "browser");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

/** Strips comments so prose naming the vocabulary stays legal. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

/** Retired provenance spellings, in identifier- or value-bearing shape. */
const BANNED: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "userOpinion local", re: /\buserOpinion\b/ },
  { label: "userRoles local", re: /\buserRoles\b/ },
  { label: "userFolders local", re: /\buserFolders\b/ },
  { label: "userGlyph local", re: /\buserGlyph\b/ },
  { label: "userColor local", re: /\buserColor\b/ },
  { label: "isUserSet method", re: /\bisUserSet\b/ },
  { label: "applyUserState helper", re: /\bapplyUserState\b/ },
  { label: "userSetIds method", re: /\buserSetIds\b/ },
  { label: "STYLE_PROVENANCE.USER member", re: /STYLE_PROVENANCE\.USER\b/ },
  {
    label: "STYLE_PROVENANCE.DECLARATION member",
    re: /STYLE_PROVENANCE\.DECLARATION\b/,
  },
  { label: "ORIGIN_KIND.USER member", re: /ORIGIN_KIND\.USER\b/ },
  { label: "USER_VIA constant", re: /\bUSER_VIA\b/ },
  { label: "UserVia type", re: /\bUserVia\b/ },
  { label: "quoted user provenance value", re: /["']user["']/ },
  { label: "quoted declaration provenance value", re: /["']declaration["']/ },
];

describe("provenance vocabulary single source", () => {
  it("has no retired user/declaration spelling in production or browser code", () => {
    const drift: string[] = [];
    for (const dir of [JS_ROOT, SNIPPET_ROOT, BROWSER_ROOT]) {
      const extensions = dir === JS_ROOT ? [".ts"] : [".js"];
      for (const file of walkFiles(dir, { skip: SKIP, extensions })) {
        const src = codeOnly(readFileSync(file, "utf8"));
        for (const { label, re } of BANNED) {
          if (re.test(src)) {
            drift.push(`${relative(ROOT, file).replace(/\\/g, "/")}: ${label}`);
          }
        }
      }
    }
    expect(drift).toEqual([]);
  });

  // The .js scan is live, not vacuous: a retired identifier in a snippet must
  // be caught too (comments are stripped, so this is a real call site).
  it("rejects a retired identifier inside a browser .js snippet", () => {
    expect(BANNED.some(({ re }) => re.test("ui.intentStore.isUserSet(id)"))).toBe(true);
  });

  // Negative controls: the two forms a regression actually takes must fail.
  it("rejects a retired provenance identifier in a source snippet", () => {
    expect(BANNED.some(({ re }) => re.test("ui.isUserSet(id)"))).toBe(true);
  });

  it("rejects a retired provenance value in a source snippet", () => {
    expect(BANNED.some(({ re }) => re.test('kind: "user"'))).toBe(true);
  });
});
