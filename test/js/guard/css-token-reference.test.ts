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

/** Blank CSS block comments (spaces, newlines kept) so a comment example
 *  (`z-index: 1`) is not read as a declaration and every later line number
 *  still points at real source. */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "));

/** Normalised `z-index:` declaration values, one per declaration. The
 *  declaration shape is `z-index: <value>` terminated by `;`, `{` or `}`;
 *  the token declarations themselves (`--foliplus-z-index-*:`) are preceded by
 *  `-`, so the leading boundary keeps them out. The property name is
 *  case-insensitive (`Z-INDEX` is the same declaration as `z-index`). */
const zIndexDeclarations = (src: string): string[] => {
  const out: string[] = [];
  for (const m of stripComments(src).matchAll(
    /(?:^|[;{}\s])z-index\s*:\s*([^;{}]+)/gi,
  )) {
    out.push(m[1].replace(/\s+/g, " ").trim());
  }
  return out;
};

/** CSS function names and `!important` are case-insensitive, but custom
 *  property names are not: canonicalise only the keywords (`var(`, `calc(`,
 *  `!important`) and leave the token name untouched so a wrong-case
 *  `--FOLIPLUS-Z-INDEX-*` is never accepted as a token. */
const canonicalizeZIndexValue = (value: string): string =>
  value
    .replace(/\bvar\(/gi, "var(")
    .replace(/\bcalc\(/gi, "calc(")
    .replace(/!\s*important\b/gi, "!important");

/** A global z-index declaration must read one of the `--foliplus-z-index-*`
 *  tokens, optionally inside `calc(var(--token) ± N)` and optionally
 *  `!important`. An offset outside `calc(...)` (`var(--token) + 3`) is not a
 *  valid CSS z-index value and is rejected; the token name is matched
 *  case-sensitively (custom properties are case-sensitive). */
const Z_INDEX_TOKEN_VALUE_RE =
  /^(?:calc\(\s*var\(\s*--foliplus-z-index-[a-z0-9-]+\s*\)\s*[+-]\s*\d+\s*\)|var\(\s*--foliplus-z-index-[a-z0-9-]+\s*\))(?:\s*!important)?$/;

const isTokenZIndexValue = (value: string): boolean =>
  Z_INDEX_TOKEN_VALUE_RE.test(canonicalizeZIndexValue(value));

/** The deliberate local stacking values (token.css "Local vs global"): a
 *  small bare value inside one component's own subtree, never a global band.
 *  Each entry is exact (`file|value` + occurrence count) and must still be
 *  present — a stale entry fails like an unallowlisted value. */
type ZIndexAllowEntry = {
  readonly file: string;
  readonly value: string;
  readonly count: number;
  readonly why: string;
};

const Z_INDEX_ALLOWLIST: readonly ZIndexAllowEntry[] = [
  {
    file: "foliplus/css/common/slider.css",
    value: "2",
    count: 1,
    why: "slider upper thumb paints over the lower thumb inside the slider's own stacking context; a global token would leak widget ordering page-wide",
  },
  {
    file: "foliplus/css/common/slider.css",
    value: "3",
    count: 1,
    why: "slider dragging thumb always wins over both thumbs inside the slider's own stacking context; local by design, never a global band",
  },
  {
    file: "foliplus/css/control/ExportControl.css",
    value: "auto !important",
    count: 1,
    why: "resets Leaflet's z-index:1000 on the corner containers so export controls are not trapped in a stacking context below the crop mask",
  },
  {
    file: "foliplus/css/control/ExportControl.css",
    value: "-1",
    count: 1,
    why: "crop handle ::before shadow sits behind the handle glyph inside the handle's own stacking context, so it never competes with other controls",
  },
  {
    file: "foliplus/css/control/LayerControl/row.css",
    value: "1",
    count: 2,
    why: "row-local paint fixes: the role label divider and the focused-row glow edge must beat their immediate sibling surfaces, not unrelated controls",
  },
  {
    file: "foliplus/css/control/LayerControl/style.css",
    value: "-1",
    count: 1,
    why: "marker chassis behind the glyph inside the marker root's own stacking context (isolation keeps the negative value from escaping)",
  },
];

/** z-index usage violations against the local-vs-global policy: every
 *  declaration must read a `--foliplus-z-index-*` token or match an exact
 *  counted allowlist entry, and every allowlist entry must still be present
 *  with its exact count (stale entries and duplicate keys are violations). */
const zIndexUsageProblems = (
  files: readonly { file: string; text: string }[],
  allowlist: readonly ZIndexAllowEntry[],
): string[] => {
  const out: string[] = [];
  const allowedByKey = new Map<string, ZIndexAllowEntry>();
  for (const entry of allowlist) {
    const key = `${entry.file}|${entry.value}`;
    if (allowedByKey.has(key)) out.push(`duplicate z-index allowlist entry ${key}`);
    allowedByKey.set(key, entry);
  }
  const seen = new Map<string, number>();
  for (const { file: rawFile, text } of files) {
    const file = rawFile.replace(/\\/g, "/");
    for (const value of zIndexDeclarations(text)) {
      if (isTokenZIndexValue(value)) continue;
      const key = `${file}|${value}`;
      const entry = allowedByKey.get(key);
      if (!entry) {
        out.push(
          `${file}: z-index: ${value} is neither a --foliplus-z-index-* token nor an allowlisted local value`,
        );
        continue;
      }
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  for (const entry of allowlist) {
    const key = `${entry.file}|${entry.value}`;
    const actual = seen.get(key) ?? 0;
    if (actual !== entry.count) {
      out.push(
        `z-index allowlist entry ${key} is stale: expected ${entry.count}, found ${actual}`,
      );
    }
  }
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

describe("z-index declarations follow the local-vs-global policy", () => {
  const paths = globSync({ cwd: ROOT, patterns: [CSS_PATTERN] }).sort();
  const sources = paths.map(path => ({
    file: relative(ROOT, resolve(ROOT, path)),
    text: readFileSync(resolve(ROOT, path), "utf8"),
  }));
  const declarations = sources.flatMap(s => zIndexDeclarations(s.text));
  const tokenRefs = declarations.filter(v => isTokenZIndexValue(v));
  const localValues = declarations.filter(v => !isTokenZIndexValue(v));

  it("scans the real stylesheet tree, not an empty walk", () => {
    expect(paths.length).toBeGreaterThan(10);
    expect(declarations.length).toBe(29);
    expect(tokenRefs.length).toBe(22);
    expect(localValues.length).toBe(7);
  });

  it("uses only a --foliplus-z-index-* token or an exact counted local allowlist entry", () => {
    expect(zIndexUsageProblems(sources, Z_INDEX_ALLOWLIST)).toEqual([]);
  });

  it("allowlist entries are exact and non-stale", () => {
    expect(Z_INDEX_ALLOWLIST.length).toBeGreaterThan(0);
    for (const entry of Z_INDEX_ALLOWLIST) {
      expect(entry.count).toBeGreaterThan(0);
      expect(entry.why.length).toBeGreaterThan(20);
      const actual = sources
        .filter(s => s.file.replace(/\\/g, "/") === entry.file)
        .flatMap(s => zIndexDeclarations(s.text))
        .filter(v => v === entry.value).length;
      expect(actual, `${entry.file}|${entry.value}`).toBe(entry.count);
    }
  });

  it("RED: a bare global z-index value is rejected", () => {
    const probe = [{ file: "foliplus/css/probe.css", text: ".x { z-index: 9990; }" }];
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "foliplus/css/probe.css: z-index: 9990 is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });

  it("RED: an unallowlisted local value or auto is rejected", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: ".x { z-index: 7; } .y { z-index: auto; }",
      },
    ];
    const problems = zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST);
    expect(problems).toContain(
      "foliplus/css/probe.css: z-index: 7 is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
    expect(problems).toContain(
      "foliplus/css/probe.css: z-index: auto is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });

  it("RED: a stale allowlist entry (count mismatch or file gone) is rejected", () => {
    const probe = [
      {
        file: "foliplus/css/common/slider.css",
        text: ".x { z-index: 3; } .y { z-index: 3; }",
      },
    ];
    const problems = zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST);
    expect(problems).toContain(
      "z-index allowlist entry foliplus/css/common/slider.css|2 is stale: expected 1, found 0",
    );
    expect(problems).toContain(
      "z-index allowlist entry foliplus/css/common/slider.css|3 is stale: expected 1, found 2",
    );
  });

  it("ignores z-index examples inside CSS comments", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: "/* z-index: 9990; */ .x { color: red; }",
      },
    ];
    expect(zIndexDeclarations(probe[0].text)).toEqual([]);
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "z-index allowlist entry foliplus/css/common/slider.css|2 is stale: expected 1, found 0",
    );
  });

  it("accepts a global token inside calc and rejects a mixed bare value", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: ".a { z-index: calc(var(--foliplus-z-index-export-base) + 3); } .b { z-index: 9990 var(--foliplus-z-index-floating); }",
      },
    ];
    expect(zIndexDeclarations(probe[0].text)).toEqual([
      "calc(var(--foliplus-z-index-export-base) + 3)",
      "9990 var(--foliplus-z-index-floating)",
    ]);
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "foliplus/css/probe.css: z-index: 9990 var(--foliplus-z-index-floating) is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });

  it("reads property names and CSS functions case-insensitively but token names exactly", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: ".a { Z-INDEX: var(--foliplus-z-index-hint); } .b { Z-Index: CALC(VAR(--foliplus-z-index-export-base) + 3); } .c { Z-INDEX: var(--foliplus-z-index-floating) !IMPORTANT; }",
      },
    ];
    expect(zIndexDeclarations(probe[0].text)).toEqual([
      "var(--foliplus-z-index-hint)",
      "CALC(VAR(--foliplus-z-index-export-base) + 3)",
      "var(--foliplus-z-index-floating) !IMPORTANT",
    ]);
    expect(
      zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST).filter(line =>
        line.startsWith("foliplus/css/probe.css"),
      ),
    ).toEqual([]);
  });

  it("RED: an uppercase Z-INDEX bare global value is rejected", () => {
    const probe = [{ file: "foliplus/css/probe.css", text: ".x { Z-INDEX: 9990; }" }];
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "foliplus/css/probe.css: z-index: 9990 is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });

  it("RED: a wrong-case token name is not accepted as a token", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: ".x { z-index: var(--FOLIPLUS-Z-INDEX-FLOATING); }",
      },
    ];
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "foliplus/css/probe.css: z-index: var(--FOLIPLUS-Z-INDEX-FLOATING) is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });

  it("RED: a token plus offset without calc is rejected", () => {
    const probe = [
      {
        file: "foliplus/css/probe.css",
        text: ".x { z-index: var(--foliplus-z-index-floating) + 3; }",
      },
    ];
    expect(zIndexUsageProblems(probe, Z_INDEX_ALLOWLIST)).toContain(
      "foliplus/css/probe.css: z-index: var(--foliplus-z-index-floating) + 3 is neither a --foliplus-z-index-* token nor an allowlisted local value",
    );
  });
});
