// test/js/guard/css-token-reference — every var(--foliplus-*) is defined or allowlisted.
//
// `common/token.css` is the single source of truth for theme custom properties.
// A rule that references a token `token.css` never declares resolves to the
// property's initial value (or invalidates the whole declaration at
// computed-value time), so a typo'd or retired token name degrades the theme
// silently — the build never sees a warning. This guard scans every
// `var(--foliplus-<name>)` in `foliplus/css/**`, checks the name is declared in
// `token.css` (or carries an inline fallback, which the reference regex skips),
// and fails on the first unknown reference. The allowlist is exact and
// reason-bearing: every entry is a deliberate dangling override hook.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TOKEN_FILE = resolve(ROOT, "foliplus/css/common/token.css");
const CSS_PATTERN = "foliplus/css/**/*.css";

/** The definition side: `--foliplus-name:` lines in token.css. Multi-line
 *  values (a value block) still carry the `name:` on their own line, so a
 *  single leading-whitespace match covers every declaration. */
const definedTokens = (src: string): Set<string> => {
  const out = new Set<string>();
  for (const m of src.matchAll(/^\s*--foliplus-([a-z0-9-]+)\s*:/gm)) out.add(m[1]);
  return out;
};

/** Every referenced token name. A `var(--foliplus-X, fallback)` is skipped:
 *  the inline fallback makes the reference safe even when X is undefined, so
 *  only bare references must resolve against token.css. */
const referencedTokens = (src: string): string[] => {
  const out: string[] = [];
  for (const m of src.matchAll(/var\(\s*--foliplus-([a-z0-9-]+)\s*\)/g)) {
    out.push(m[1]);
  }
  return out;
};

/** Deliberate hooks: an undefined token used on purpose. Every entry needs a
 *  reason and must still be referenced (the stale check below). */
const ALLOWLIST: readonly { name: string; why: string }[] = [
  {
    name: "input-focus-shadow",
    why: "deliberate dangling override hook: token.css never declares it, so the input focus box-shadow is invalid at computed-value time (border-only focus); set it on an ancestor to add a glow",
  },
];

/** Report unknown references as `file: --foliplus-name` (one per reference). */
const unknownReferences = (files: { file: string; text: string }[]): string[] => {
  const defined = definedTokens(readFileSync(TOKEN_FILE, "utf8"));
  const allowed = new Set(ALLOWLIST.map(e => e.name));
  const out: string[] = [];
  for (const { file, text } of files) {
    for (const name of referencedTokens(text)) {
      if (!defined.has(name) && !allowed.has(name)) {
        out.push(`${file}: --foliplus-${name}`);
      }
    }
  }
  return out;
};

describe("css token references stay defined", () => {
  const paths = globSync({ cwd: ROOT, patterns: [CSS_PATTERN] }).sort();
  const sources = paths.map(path => ({
    file: relative(ROOT, resolve(ROOT, path)),
    text: readFileSync(resolve(ROOT, path), "utf8"),
  }));

  it("scans the real stylesheet tree, not an empty walk", () => {
    expect(paths.length).toBeGreaterThan(10);
    const refs = sources.flatMap(s => referencedTokens(s.text));
    expect(refs.length).toBeGreaterThan(100);
  });

  it("references only defined or allowlisted tokens", () => {
    expect(unknownReferences(sources)).toEqual([]);
  });

  it("allowlist entries are not stale (each name is actually referenced)", () => {
    const refs = new Set(sources.flatMap(s => referencedTokens(s.text)));
    for (const entry of ALLOWLIST) {
      expect(
        refs.has(entry.name),
        `allowlisted ${entry.name} is no longer referenced; remove the entry`,
      ).toBe(true);
    }
  });

  it("RED: an unknown reference is reported", () => {
    const tampered = [
      { file: "probe.css", text: ".x { color: var(--foliplus-unknown-probe); }" },
    ];
    expect(unknownReferences(tampered)).toEqual([
      "probe.css: --foliplus-unknown-probe",
    ]);
  });

  it("RED: an allowlisted reference is accepted", () => {
    const tampered = [
      {
        file: "probe.css",
        text: ".x { box-shadow: var(--foliplus-input-focus-shadow); }",
      },
    ];
    expect(unknownReferences(tampered)).toEqual([]);
  });
});
