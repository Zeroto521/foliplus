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

/** The selectors the owner paints as shared state. Derived, never listed. */
const sharedStateSelectors = (rules: readonly Rule[]): Set<string> => {
  const out = new Set<string>();
  for (const rule of rules) {
    if (rule.file !== OWNER) continue;
    const isState = rule.declarations.some(
      declaration =>
        declaration === DISABLED_MARKER ||
        STATE_TOKENS.some(token => declaration.includes(token)),
    );
    if (isState) out.add(rule.selector);
  }
  return out;
};

/** A deliberate exception: an exact `file:selector:declaration` with its why. */
type Allowance = {
  readonly file: string;
  readonly selector: string;
  readonly declaration: string;
  readonly reason: string;
};

/** Empty today: the shared state has no legitimate second declaration. */
const ALLOWLIST: readonly Allowance[] = [];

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

/** Every rule that redeclares a shared state body or one of its selectors
 *  outside the owner. Pure: the teeth below feed it injected rules. */
const rawProblems = (rules: readonly Rule[]): Problem[] => {
  const shared = sharedStateSelectors(rules);
  const problems: Problem[] = [];
  for (const rule of rules) {
    if (rule.file === OWNER) continue;
    for (const declaration of rule.declarations) {
      // A `background` USING the token is a state body; the custom-property
      // definition in token.css (`--x: ...`) is not.
      const paintsState =
        declaration.startsWith("background") &&
        STATE_TOKENS.some(token => declaration.includes(`var(${token})`));
      if (!paintsState) continue;
      problems.push({
        file: rule.file,
        selector: rule.selector,
        declaration,
        text: `${rule.file}: ${rule.selector} { ${declaration} }`,
      });
    }
    if (shared.has(rule.selector)) {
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
    expect(rules.length).toBeGreaterThan(100);
    // Anti-vacuous: a dismantled state block must not silently pass.
    expect(sharedStateSelectors(rules).size).toBeGreaterThanOrEqual(13);
  });

  it("keeps every shared state body and selector in menu.css", () => {
    expect(rawProblems(commonRules())).toEqual([]);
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
        "  color: var(--foliplus-text-muted);",
        "}",
      ].join("\n"),
    );
    const problems = rawProblems([...owner, ...copied]);
    expect(problems.map(problem => problem.text)).toEqual([
      "dropdown.css: .foliplus-dropdown-option:hover { background: var(--foliplus-menu-row-hover-bg) }",
      'dropdown.css: .foliplus-scheme-picker-item[aria-disabled="true"] redeclares a shared state selector',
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
