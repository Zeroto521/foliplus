// test/js/guard/search-class-css-owner — new search classes need a const owner and a CSS rule.
// The generic class-owner guard pins one JS owner per foliplus-* token. It does not
// ask whether the token is actually styled, so a new aria-live or mode-group class
// can ship with a constant and no CSS rule. This guard pins that second half:
// every foliplus-search-* token in production code is declared by the SearchControl
// class vocabulary, and the three new layout tokens keep their CSS rule file.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { VISUALLY_HIDDEN_CLASS } from "#ui/index.js";
import { CLASSES } from "#control/SearchControl/const.js";
import { stripComments } from "#script/check/source-scan.mjs";

const ROOT = process.cwd();
const TOKEN = /foliplus-search-[a-z0-9-]+/g;
const DECLARED = new Set(
  Object.values(CLASSES).filter(token => token.startsWith("foliplus-search-")),
);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

const tokensIn = (src: string): string[] => [
  ...new Set(stripComments(src).match(TOKEN) ?? []),
];

const tokensUnder = (dir: string, suffix: RegExp): string[] =>
  [...walk(join(ROOT, dir))]
    .filter(file => suffix.test(file))
    .flatMap(file => tokensIn(readFileSync(file, "utf8")));

const hasRule = (css: string, token: string): boolean =>
  new RegExp("\\." + token + "(?![A-Za-z0-9_-])").test(css);

const STYLED = [
  {
    token: CLASSES.MODE_GROUP,
    file: "foliplus/css/control/SearchControl.css",
    label: "mode group",
  },
  {
    token: CLASSES.LIVE_REGION,
    file: "foliplus/css/control/SearchControl.css",
    label: "live region",
  },
  {
    token: VISUALLY_HIDDEN_CLASS.ROOT,
    file: "foliplus/css/common/reset.css",
    label: "shared visually-hidden utility",
  },
];

describe("SearchControl class tokens keep one vocabulary and one CSS rule", () => {
  it("declares every foliplus-search-* token in the SearchControl constants", () => {
    const written = [
      ...new Set([
        ...tokensUnder("foliplus/js", /\.ts$/),
        ...tokensUnder("foliplus/css", /\.css$/),
      ]),
    ];
    expect(written.filter(token => !DECLARED.has(token))).toEqual([]);
  });

  it("keeps the new layout tokens styled in their owner stylesheet", () => {
    for (const { token, file, label } of STYLED) {
      const css = readFileSync(join(ROOT, file), "utf8");
      expect(hasRule(css, token), label + " has no CSS rule: " + token).toBe(true);
    }
  });

  it("goes RED for an undeclared token and for a removed CSS rule", () => {
    const synthetic = tokensIn(
      "const c = 'foliplus-search-never-declared'; " +
        "// foliplus-search-comment-only",
    );
    expect(synthetic.filter(token => !DECLARED.has(token))).toEqual([
      "foliplus-search-never-declared",
    ]);
    const css = readFileSync(
      join(ROOT, "foliplus/css/control/SearchControl.css"),
      "utf8",
    );
    expect(hasRule(css.replace("." + CLASSES.MODE_GROUP, ""), CLASSES.MODE_GROUP)).toBe(
      false,
    );
  });
});
