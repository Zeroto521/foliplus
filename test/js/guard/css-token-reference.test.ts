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

/** Z-index tokens are one vocabulary: every `--foliplus-z-*` / `--foliplus-*-z`
 *  declaration is named `--foliplus-z-index-<domain>-<role>` (z-index-export-base,
 *  z-index-floating, ...). A `z-<role>` prefix or a `<name>-z` suffix is a
 *  second spelling of the same concept and is reported. */
const Z_INDEX_TOKEN_RE = /^z-index-[a-z]+(-[a-z]+)*$/;

/** The z-index-looking token names among `names` (without the prefix). */
const zIndexTokens = (names: Iterable<string>): string[] =>
  [...names].filter(
    name => name.startsWith("z-") || name.endsWith("-z") || name.includes("z-index"),
  );

/** Report every z-index-looking name that does not follow the one shape. */
const zIndexShapeProblems = (names: Iterable<string>): string[] =>
  zIndexTokens(names)
    .filter(name => !Z_INDEX_TOKEN_RE.test(name))
    .map(name => `--foliplus-${name} is not --foliplus-z-index-<domain>-<role>`);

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

/** Declared tokens no stylesheet references via `var()`. A token consumed by
 *  the JS runtime (read through getComputedStyle, never a `var()` reference)
 *  or a reserved theme role is allowlisted with a reason. A genuinely retired
 *  token must be removed from token.css, not carried here forever. */
const ORPHAN_ALLOWLIST: readonly { name: string; why: string }[] = [
  {
    name: "alpha-10",
    why: "reserved theme role: declared for alpha-scale completeness, no consumer yet (see token.css comment)",
  },
  {
    name: "surface-raised",
    why: "reserved theme role: declared as a design-token role, composed downstream; no var() consumer yet (see CHANGELOG)",
  },
  {
    name: "label-font-family",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
  },
  {
    name: "label-font-size",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
  },
  {
    name: "label-font-weight",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
  },
  {
    name: "label-color",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
  },
  {
    name: "label-halo-color",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
  },
  {
    name: "label-halo-width",
    why: "cross-stack: read by the JS label renderer via getComputedStyle, never a var() reference",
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

/** Declared-but-unreferenced tokens (orphans). The definition side is
 *  token.css; the reference side is every stylesheet. A token that is neither
 *  referenced via `var()` nor allowlisted is a retired declaration and must
 *  leave token.css. */
const orphanTokens = (files: { file: string; text: string }[]): string[] => {
  const defined = definedTokens(readFileSync(TOKEN_FILE, "utf8"));
  const referenced = new Set(files.flatMap(f => referencedTokens(f.text)));
  const allowed = new Set(ORPHAN_ALLOWLIST.map(e => e.name));
  return [...defined].filter(name => !referenced.has(name) && !allowed.has(name));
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

  it("declares no orphan token (defined but unreferenced and unallowlisted)", () => {
    expect(orphanTokens(sources)).toEqual([]);
    for (const entry of ORPHAN_ALLOWLIST) {
      expect(entry.why.length).toBeGreaterThan(20);
    }
  });

  it("orphan allowlist entries are not stale (each is still a declared, unreferenced token)", () => {
    const defined = definedTokens(readFileSync(TOKEN_FILE, "utf8"));
    const refs = new Set(sources.flatMap(s => referencedTokens(s.text)));
    expect(ORPHAN_ALLOWLIST.length).toBeGreaterThan(0);
    for (const entry of ORPHAN_ALLOWLIST) {
      expect(
        defined.has(entry.name),
        `orphan-allowlisted ${entry.name} is no longer declared; remove the entry`,
      ).toBe(true);
      expect(
        refs.has(entry.name),
        `orphan-allowlisted ${entry.name} is now referenced via var(); remove the entry`,
      ).toBe(false);
    }
  });

  it("RED: an unallowlisted orphan token is reported", () => {
    const defined = definedTokens(readFileSync(TOKEN_FILE, "utf8"));
    const allowed = new Set(ORPHAN_ALLOWLIST.map(e => e.name));
    // Pick a defined token the allowlist does not exempt, then build a probe
    // that references every other defined token via var(). The chosen token
    // is then the only orphan and must be reported.
    const target = [...defined].find(name => !allowed.has(name)) as string;
    const probeText = [...defined]
      .filter(name => name !== target)
      .map(name => `--probe-${name}: var(--foliplus-${name});`)
      .join("\n");
    expect(orphanTokens([{ file: "probe.css", text: probeText }])).toEqual([target]);
  });
});

describe("z-index tokens keep one vocabulary", () => {
  it("every z-index token in token.css is named --foliplus-z-index-<domain>-<role>", () => {
    const defined = definedTokens(readFileSync(TOKEN_FILE, "utf8"));
    const zTokens = zIndexTokens(defined);
    // Non-empty scan: the real tree carries the control and export ladders.
    expect(zTokens.length).toBeGreaterThanOrEqual(10);
    expect(zTokens).toEqual(
      expect.arrayContaining(["z-index-export-base", "z-index-floating"]),
    );
    expect(zIndexShapeProblems(defined)).toEqual([]);
  });

  it("RED: a z- prefix or -z suffix token name is reported", () => {
    expect(
      zIndexShapeProblems(["z-index-floating", "z-export-base", "export-controls-z"]),
    ).toEqual([
      "--foliplus-z-export-base is not --foliplus-z-index-<domain>-<role>",
      "--foliplus-export-controls-z is not --foliplus-z-index-<domain>-<role>",
    ]);
  });
});
