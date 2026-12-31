// test/js/guard/menu-state-css - the shared menu item state lives in one stylesheet.
//
// The hover / press / disabled / selected state of every menu row (dropdown
// option, search result, LayerControl "more" action, scheme-picker item) is
// declared once in `common/menu.css`. A later edit could copy one block back
// into the widget it came from, look right in that widget, and let the two
// drift. The shared set is derived FROM the owner - the rules that paint the
// menu-row tokens or the disabled cursor - so editing menu.css moves this
// guard with it instead of leaving a second copy of the rule list here.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectSources } from "#script/check/source-scan.mjs";

const ROOT = process.cwd();
const COMMON = resolve(ROOT, "foliplus/css/common");
/** The stylesheet that owns the shared state language. */
const OWNER = "menu.css";
/** The menu-row paint tokens: a background using one of them IS a shared
 *  state body. `token.css` declares the custom properties themselves, not
 *  these uses, so it never matches. */
const STATE_TOKENS = [
  "--foliplus-menu-row-hover-bg",
  "--foliplus-menu-row-selected-bg",
  "--foliplus-accent-soft-bg",
];
/** The disabled body's marker; the muted ink alone is too common elsewhere. */
const DISABLED_MARKER = "cursor: not-allowed";

type Rule = {
  readonly file: string;
  readonly selector: string;
  readonly declarations: readonly string[];
};

/** Split a selector list on commas that are not inside `(...)`. */
const selectorList = (prelude: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let buf = "";
  for (const ch of prelude) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      if (buf.trim()) out.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
};

const normalizeSelector = (selector: string): string =>
  selector
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*([>+~])\s*/g, " $1 ");

/** Combine a nested selector with its parents, resolving `&`. */
const combine = (parents: readonly string[], selector: string): string => {
  const parent = parents.join(" ");
  if (!parent) return selector;
  return selector.includes("&")
    ? selector.replaceAll("&", parent)
    : `${parent} ${selector}`;
};

/** Minimal CSS rule reader: selector lists with their declaration blocks.
 *  Nested blocks flatten onto their parent selector; at-rules (`@media`, ...)
 *  are scopes, not selectors, so a state rule inside one is still that rule. */
const parseCss = (file: string, source: string): Rule[] => {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const frames: { prelude: string; declarations: string[] }[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      frames.push({ prelude: buf.trim().replace(/\s+/g, " "), declarations: [] });
      buf = "";
      continue;
    }
    if (ch === "}") {
      const frame = frames.pop();
      if (frame) {
        if (buf.trim()) frame.declarations.push(buf.trim().replace(/\s+/g, " "));
        buf = "";
        if (!frame.prelude.startsWith("@") && frame.declarations.length > 0) {
          const parents = frames
            .filter(f => !f.prelude.startsWith("@"))
            .map(f => f.prelude);
          for (const selector of selectorList(frame.prelude)) {
            rules.push({
              file,
              selector: normalizeSelector(combine(parents, selector)),
              declarations: frame.declarations,
            });
          }
        }
      }
      continue;
    }
    if (ch === ";") {
      const declaration = buf.trim().replace(/\s+/g, " ");
      buf = "";
      if (declaration && frames.length > 0) {
        frames[frames.length - 1].declarations.push(declaration);
      }
      continue;
    }
    buf += ch;
  }
  return rules;
};

/** Every common stylesheet, parsed once. The file walk is the shared one. */
const commonRules = (): Rule[] =>
  collectSources(COMMON, { suffixes: [".css"] }).flatMap(absolute => {
    const file = relative(COMMON, absolute).replace(/\\/g, "/");
    return parseCss(file, readFileSync(absolute, "utf8"));
  });

/** A rule is shared state when it paints a menu-row token or the disabled
 *  cursor; its WHOLE declaration list and selector list are then the shared
 *  vocabulary (ink, wash, cursor, box-shadow included - not just backgrounds). */
const isStateRule = (rule: Rule): boolean =>
  rule.declarations.some(
    declaration =>
      declaration === DISABLED_MARKER ||
      STATE_TOKENS.some(token => declaration.includes(token)),
  );

/** The owner's shared state, derived from the owner itself. */
const sharedStateOf = (
  rules: readonly Rule[],
): { selectors: Set<string>; declarations: Set<string> } => {
  const selectors = new Set<string>();
  const declarations = new Set<string>();
  for (const rule of rules) {
    if (rule.file !== OWNER || !isStateRule(rule)) continue;
    selectors.add(rule.selector);
    for (const declaration of rule.declarations) declarations.add(declaration);
  }
  return { selectors, declarations };
};

/** A deliberate exception: an exact `file:selector:declaration` with its why. */
type Allowance = {
  readonly file: string;
  readonly selector: string;
  readonly declaration: string;
  readonly reason: string;
};

/** Generic vocabulary the menu state happens to share with other widgets:
 *  muted placeholder ink and a disabled slider's cursor are local affordances,
 *  not copies of a menu row. Each entry is exact (file + selector + declaration)
 *  and stale-checked, so a copy under a new selector is still a violation. */
const ALLOWLIST: readonly Allowance[] = [
  {
    file: "dropdown.css",
    selector: ".foliplus-dropdown-trigger.foliplus-dropdown-placeholder",
    declaration: "color: var(--foliplus-text-muted)",
    reason: "placeholder ink is the shared muted convention, not a menu row",
  },
  {
    file: "form.css",
    selector: ".foliplus-form-number-suffix",
    declaration: "color: var(--foliplus-text-muted)",
    reason: "a read-only unit suffix is muted for its own reason",
  },
  {
    file: "input.css",
    selector: ".foliplus-input::placeholder",
    declaration: "color: var(--foliplus-text-muted)",
    reason: "input placeholder ink is a form convention",
  },
  {
    file: "slider.css",
    selector: ".foliplus-slider.foliplus-is-disabled .foliplus-slider-track",
    declaration: "cursor: not-allowed",
    reason: "a disabled slider track owns its own cursor affordance",
  },
  {
    file: "slider.css",
    selector: ".foliplus-slider.foliplus-is-disabled .foliplus-slider-thumb",
    declaration: "cursor: not-allowed",
    reason: "a disabled slider thumb owns its own cursor affordance",
  },
];

type Problem = {
  readonly file: string;
  readonly selector: string;
  readonly declaration: string;
  readonly text: string;
};

const keyOf = (problem: {
  file: string;
  selector: string;
  declaration: string;
}): string => `${problem.file}:${problem.selector}:${problem.declaration}`;

/** The shared paint token a declaration uses, if any. A longhand
 *  (`background-color:`) and a shorthand (`background:`) that use the same
 *  token state the same fact, so the token - not the property spelling - is
 *  the identity for token-bearing declarations. */
const stateTokenOf = (declaration: string): string | null =>
  STATE_TOKENS.find(token => declaration.includes(`var(${token})`)) ?? null;

/** Every rule that redeclares a shared state body or one of its selectors
 *  outside the owner. Pure: the teeth below feed it injected rules. */
const rawProblems = (rules: readonly Rule[]): Problem[] => {
  const shared = sharedStateOf(rules);
  const sharedTokens = new Set(
    [...shared.declarations]
      .map(stateTokenOf)
      .filter((token): token is string => token !== null),
  );
  const problems: Problem[] = [];
  for (const rule of rules) {
    if (rule.file === OWNER) continue;
    for (const declaration of rule.declarations) {
      // A custom-property definition (`--x: ...`) is token.css's own fact,
      // not a state declaration that happens to name a token.
      const token = declaration.startsWith("--") ? null : stateTokenOf(declaration);
      const copiesState =
        shared.declarations.has(declaration) ||
        (token !== null && sharedTokens.has(token));
      if (!copiesState) continue;
      problems.push({
        file: rule.file,
        selector: rule.selector,
        declaration,
        text: `${rule.file}: ${rule.selector} { ${declaration} }`,
      });
    }
    if (shared.selectors.has(rule.selector)) {
      problems.push({
        file: rule.file,
        selector: rule.selector,
        declaration: "",
        text: `${rule.file}: ${rule.selector} redeclares a shared state selector`,
      });
    }
  }
  return problems;
};

const unallowed = (
  problems: readonly Problem[],
  allow: readonly Allowance[] = ALLOWLIST,
): Problem[] =>
  problems.filter(problem => !allow.some(entry => keyOf(entry) === keyOf(problem)));

const staleAllowlist = (
  problems: readonly Problem[],
  allow: readonly Allowance[] = ALLOWLIST,
): string[] =>
  allow.map(keyOf).filter(key => !problems.some(problem => keyOf(problem) === key));

describe("shared menu state CSS", () => {
  it("scans the common stylesheets and finds the shared state in the owner", () => {
    const rules = commonRules();
    // Anti-vacuous without pinning today's counts: the walk must reach the
    // known tree, and the owner must still yield BOTH halves of the shared
    // vocabulary. A dismantled block fails here instead of passing empty.
    expect(rules.some(rule => rule.file === "token.css")).toBe(true);
    const shared = sharedStateOf(rules);
    expect(shared.selectors.size).toBeGreaterThan(0);
    expect(shared.declarations.size).toBeGreaterThan(0);
  });

  it("keeps every shared state body and selector in menu.css", () => {
    expect(unallowed(rawProblems(commonRules()))).toEqual([]);
  });

  it("the allowlist is live: no stale entry, every reason non-empty", () => {
    const problems = rawProblems(commonRules());
    expect(staleAllowlist(problems)).toEqual([]);
    for (const entry of ALLOWLIST) {
      expect(
        entry.reason.trim().length,
        `${keyOf(entry)} needs a reason`,
      ).toBeGreaterThan(0);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  it("teeth: a copied state body and a copied selector are problems", () => {
    const owner = parseCss(OWNER, readFileSync(resolve(COMMON, OWNER), "utf8"));
    const copied = parseCss(
      "dropdown.css",
      [
        ".foliplus-dropdown-option:hover {",
        "  background: var(--foliplus-menu-row-hover-bg);",
        "}",
        '.foliplus-scheme-picker-item[aria-disabled="true"] {',
        "  border-color: pink;",
        "}",
        ".foliplus-probe:hover {",
        "  color: var(--foliplus-menu-row-hover-ink);",
        "}",
        '.foliplus-probe[aria-disabled="true"] {',
        "  color: var(--foliplus-text-muted);",
        "  cursor: not-allowed;",
        "}",
        ".foliplus-probe:hover {",
        "  background-color: var(--foliplus-menu-row-hover-bg);",
        "}",
        ".foliplus-probe:hover {",
        "  background-color: var(--foliplus-accent-light);",
        "}",
      ].join("\n"),
    );
    const problems = rawProblems([...owner, ...copied]);
    expect(problems.map(problem => problem.text)).toEqual([
      "dropdown.css: .foliplus-dropdown-option:hover { background: var(--foliplus-menu-row-hover-bg) }",
      'dropdown.css: .foliplus-scheme-picker-item[aria-disabled="true"] redeclares a shared state selector',
      "dropdown.css: .foliplus-probe:hover { color: var(--foliplus-menu-row-hover-ink) }",
      'dropdown.css: .foliplus-probe[aria-disabled="true"] { color: var(--foliplus-text-muted) }',
      'dropdown.css: .foliplus-probe[aria-disabled="true"] { cursor: not-allowed }',
      "dropdown.css: .foliplus-probe:hover { background-color: var(--foliplus-menu-row-hover-bg) }",
    ]);
  });

  it("teeth: an allowlisted problem is filtered and a stale entry is reported", () => {
    const problem: Problem = {
      file: "dropdown.css",
      selector: ".foliplus-dropdown-option:hover",
      declaration: "background: var(--foliplus-menu-row-hover-bg)",
      text: "dropdown.css: .foliplus-dropdown-option:hover { background: var(--foliplus-menu-row-hover-bg) }",
    };
    const allow: Allowance[] = [
      {
        file: problem.file,
        selector: problem.selector,
        declaration: problem.declaration,
        reason: "probe keeps a local hover override",
      },
    ];
    expect(unallowed([problem], allow)).toEqual([]);
    expect(
      staleAllowlist(
        [problem],
        [
          ...allow,
          {
            file: "gone.css",
            selector: ".gone:hover",
            declaration: "background: var(--foliplus-accent-soft-bg)",
            reason: "removed probe",
          },
        ],
      ),
    ).toEqual(["gone.css:.gone:hover:background: var(--foliplus-accent-soft-bg)"]);
  });
});
