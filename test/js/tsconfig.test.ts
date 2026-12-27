import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Production sources carry no type-system bypasses. Measured here at build time,
// not in tsc, because these are text properties: no checker reports the number
// of `as any` in the tree.
//
// These are not lint duplicates — eslint's ban-ts-comment only flags @ts-*
// lines it can classify, and no rule checks for `as any`. Without this the audit
// finding "24 bypasses" could come back silently.
//
// The scan runs on two surfaces, never on raw text. `as any` is a type escape
// only in CODE: a comment that says "treat it as any other row" is prose, and a
// string literal that contains "as any" is data — a raw regex flags both, and a
// guard that fails on prose is a guard someone deletes. A @ts-* directive is the
// mirror image: it lives in a comment, so it is matched against comments only (a
// string that spells "@ts-ignore" disables nothing). Both surfaces keep every
// offset, so a match still points at the line it came from.
//
// The test tree additionally holds `as never` to a two-way burn-down baseline
// (AS_NEVER_BASELINE): a file may not exceed its measured count, and an entry
// whose casts are all gone fails stale, so a cleanup batch deletes its entries
// instead of leaving free budget behind.

// Repo root via vitest's cwd — the convention build.test.ts and the bundle
// size check use. This test walks the production tree and reads the program
// file it guards.
const REPO_ROOT = process.cwd();
const SRC = resolve(REPO_ROOT, "foliplus/js");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
};

const files = walk(SRC);
const read = (p: string) => readFileSync(p, "utf-8");
const rel = (p: string) => p.slice(REPO_ROOT.length + 1).replace(/\\/g, "/");

/** The guard's own file states `as any` in prose and in the negative fixtures
 *  below, so it is the one test file the test-tree scan skips. */
const GUARD_SELF = "test/js/tsconfig.test.ts";

/** The test tree is a type-escape surface too: `as any` in a test hides a
 *  wrong fixture exactly as silently as in production. The scan reuses the
 *  same code surface and prefilter, so comments, strings and templates stay
 *  prose/data. The @ts-* directives are NOT extended here: a negative type
 *  test legitimately uses `@ts-expect-error` to prove a shape is rejected. */
const testFiles = walk(resolve(REPO_ROOT, "test/js")).filter(
  f => rel(f) !== GUARD_SELF,
);

// No alias reaches test/js (package.json imports, the build aliases and
// vitest.config.mjs all stop at foliplus/js and script/), so read the program
// file through the one const this test needs anyway.
const prodTsconfig = read(resolve(REPO_ROOT, "tsconfig.json"));
const testTsconfig = read(resolve(REPO_ROOT, "test/js/tsconfig.json"));

// tsconfig.json is JSON with comments (tsconfig's own dialect), which JSON.parse
// rejects. Strip line comments before parsing — the file carries no // inside
// a string value, so a per-line strip is exact here.
const stripJsonComments = (text: string): string =>
  text
    .split("\n")
    .map(line => {
      const i = line.indexOf("//");
      return i >= 0 ? line.slice(0, i) : line;
    })
    .join("\n");

/** The three tsconfig facts this guard owns, as pure predicates so the real
 *  assertions and their teeth run the SAME rule: a predicate that stops
 *  rejecting a broken config turns the teeth red, not just the real check. */
type TsConfig = {
  extends?: string;
  compilerOptions?: { strict?: boolean };
  include?: string[];
};

/** The test program must extend the production one, never a sibling copy. */
const extendsProduction = (cfg: TsConfig): boolean =>
  cfg.extends === "../../tsconfig.json";

/** Only an explicit `strict: false` is a relaxation: the test program
 *  inherits strictness from the production program rather than restating it,
 *  so an absent flag is the normal shape, not a weakening. */
const relaxesStrictness = (cfg: TsConfig): boolean =>
  cfg.compilerOptions?.strict === false;

/** The ambient declaration must be listed by name, exactly once, never globbed. */
const ambientIncludeProblems = (cfg: TsConfig): string[] => {
  const dts = (cfg.include ?? []).filter(g => g.endsWith(".d.ts"));
  const problems: string[] = [];
  if (dts.length !== 1) {
    problems.push(`expected exactly one .d.ts include, got ${dts.length}`);
  }
  for (const entry of dts) {
    if (!entry.endsWith("foliplus/js/type/global.d.ts")) {
      problems.push(`unexpected ambient declaration: ${entry}`);
    }
    if (/[*?[{]/.test(entry)) {
      problems.push(`ambient declaration is a glob: ${entry}`);
    }
  }
  return problems;
};

// ── Source surfaces ──────────────────────────────────────────────────────
// A literal body is masked as a whole. In a template literal only the text
// (head/middle/tail) is literal: the ${…} interpolations stay code, so a cast
// written inside one is still a cast.
const LITERAL_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
]);

type Surface = "code" | "comments";

/** Character mask of every string/template/regex literal body. */
const literalMask = (source: string): Uint8Array => {
  const masked = new Uint8Array(source.length);
  const file = ts.createSourceFile("guard.ts", source, ts.ScriptTarget.Latest, false);
  const visit = (node: ts.Node): void => {
    if (LITERAL_KINDS.has(node.kind)) {
      for (let i = node.getStart(file); i < node.getEnd(); i += 1) {
        masked[i] = 1;
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return masked;
};

const pushBlanked = (out: string[], text: string): void => {
  for (const char of text) out.push(char === "\n" ? "\n" : " ");
};

/** The two surfaces a banned pattern can live on, both offset-preserving. */
const sourceViews = (source: string): Record<Surface, string> => {
  const masked = literalMask(source);
  const code: string[] = [];
  const comments: string[] = [];
  let i = 0;
  while (i < source.length) {
    if (masked[i]) {
      // Literal body: neither code nor a comment.
      code.push(source[i] === "\n" ? "\n" : " ");
      comments.push(source[i] === "\n" ? "\n" : " ");
      i += 1;
      continue;
    }
    const pair = source.slice(i, i + 2);
    if (pair === "//") {
      const start = i;
      while (i < source.length && source[i] !== "\n") i += 1;
      const text = source.slice(start, i);
      pushBlanked(code, text);
      comments.push(text);
      continue;
    }
    if (pair === "/*") {
      const close = source.indexOf("*/", i + 2);
      const stop = close < 0 ? source.length : close + 2;
      const text = source.slice(i, stop);
      pushBlanked(code, text);
      comments.push(text);
      i = stop;
      continue;
    }
    code.push(source[i]);
    comments.push(source[i] === "\n" ? "\n" : " ");
    i += 1;
  }
  return { code: code.join(""), comments: comments.join("") };
};

/** One parse per file, shared by every pattern below. */
const viewCache = new Map<string, Record<Surface, string>>();

/** Files whose AST has been built. This is the guard's cost: the raw prefilter
 *  exists to keep it near the narrow-cast allowlist, not the tree size. A
 *  prefilter that accidentally returns true restores the whole-tree parse (the
 *  20 s test #1421 fixed) while every assertion still passes, so the parses are
 *  counted and pinned below. */
let parsedFiles = 0;

const viewsOf = (file: string): Record<Surface, string> => {
  let views = viewCache.get(file);
  if (!views) {
    parsedFiles += 1;
    views = sourceViews(read(file));
    viewCache.set(file, views);
  }
  return views;
};

/** Raw source per file, so the cheap prefilter runs before any parse. */
const rawCache = new Map<string, string>();
const rawOf = (file: string): string => {
  let raw = rawCache.get(file);
  if (raw === undefined) {
    raw = read(file);
    rawCache.set(file, raw);
  }
  return raw;
};

/** Whitespace as the regex `\s` sees it, so the prefilter cannot miss a
 *  `\s+` match the masked surface would make. */
const isWhitespace = (char: string): boolean => /\s/.test(char);

/** Skip whitespace and comments; returns the index of the next code char. */
const skipTrivia = (source: string, from: number): number => {
  let i = from;
  while (i < source.length) {
    const ch = source[i];
    if (isWhitespace(ch)) {
      i += 1;
    } else if (ch === "/" && source[i + 1] === "/") {
      const newline = source.indexOf("\n", i + 2);
      i = newline < 0 ? source.length : newline + 1;
    } else if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close < 0 ? source.length : close + 2;
    } else {
      break;
    }
  }
  return i;
};

/** Word char for the prefilter. `$` is included here, while the judgment
 *  regexes use `\b` (where `$` does NOT end a word). The one disagreement is
 *  `y as any$Foo`: the masked code surface matches `\bas\s+any\b` there, but
 *  that is a type named `any$Foo`, not an `as any` escape, so the prefilter
 *  rejecting it is deliberate — a real escape cannot bind a `$`-prefixed
 *  identifier directly after `any`. Pinned by the "$ adjacency" test below. */
const isWordChar = (char: string | undefined): boolean =>
  char !== undefined && /[A-Za-z0-9_$]/.test(char);

const isWordAt = (source: string, at: number, word: string): boolean =>
  source.startsWith(word, at) &&
  !isWordChar(source[at - 1]) &&
  !isWordChar(source[at + word.length]);

/** Raw-text prefilter: the words separated only by whitespace/comments. A type
 *  assertion cannot put a literal between its 'as' and the type, so this sees
 *  every match the masked code surface can hold — a file it rejects needs no
 *  parse at all. */
const hasTokenSequence = (
  source: string,
  first: RegExp,
  rest: readonly string[],
): boolean => {
  for (const match of source.matchAll(first)) {
    let at = match.index + match[0].length;
    let ok = true;
    for (const word of rest) {
      at = skipTrivia(source, at);
      if (!isWordAt(source, at, word)) {
        ok = false;
        break;
      }
      at += word.length;
    }
    if (ok) return true;
  }
  return false;
};

/** Match one pattern on its surface behind its raw prefilter. The prefilter is
 *  a superset of the surface match, so a hit it rejects is zero either way and
 *  the count is unchanged. */
const matchesIn = (
  file: string,
  re: RegExp,
  surface: Surface,
  prefilter: (source: string) => boolean,
): number => {
  const raw = rawOf(file);
  if (!prefilter(raw)) return 0;
  return (viewsOf(file)[surface].match(re) || []).length;
};

// `\bas\s+any\b` also matches `as any[]`, because `any` is followed by a
// non-word character (`[`) and the boundary holds. That is intended: widening
// to `any[]` is still a type escape, not a false positive. A legitimate
// `as any[]` therefore cannot be exempted by loosening this pattern. The
// BANNED loop has no allowance table of its own (NARROW_CASTS covers only the
// double assertions further down), so an exception would first have to add one
// - visibly and countably - rather than silently widening the regex. The regex
// is shared with the teeth tests below, so a change here cannot leave them
// testing a stale copy.
const AS_ANY = /\bas\s+any\b/g;
/** Raw-text prefilter for `as any`, shared by the production and test scans. */
const hasAsAnyToken = (source: string): boolean =>
  hasTokenSequence(source, /\bas\b/g, ["any"]);

type BannedPattern = {
  name: string;
  re: RegExp;
  surface: Surface;
  /** Raw-text necessary condition, run before the AST mask. */
  prefilter: (source: string) => boolean;
};

const BANNED: BannedPattern[] = [
  {
    name: "`as any`",
    re: AS_ANY,
    surface: "code",
    prefilter: hasAsAnyToken,
  },
  {
    name: "`@ts-ignore`",
    re: /@ts-ignore/g,
    surface: "comments",
    prefilter: source => source.includes("@ts-ignore"),
  },
  {
    name: "`@ts-expect-error`",
    re: /@ts-expect-error/g,
    surface: "comments",
    prefilter: source => source.includes("@ts-expect-error"),
  },
  {
    name: "`@ts-nocheck`",
    re: /@ts-nocheck/g,
    surface: "comments",
    prefilter: source => source.includes("@ts-nocheck"),
  },
];

// Unlike `as any`, a double assertion is not always wrong: narrowing down to a
// Leaflet internal field or seeding a deliberately incomplete namespace is the
// idiomatic escape hatch, and the call sites say so in a comment. Hold the
// count flat rather than banning it — the bar is "no new ones", which still
// catches a future `as unknown as any`-style laundering. The table is
// two-way: an entry may not be exceeded, and it must still have a cast left
// (the stale-allowance test below owns the second direction).
const NARROW_CASTS = [
  { f: "core/mapApi.ts", n: 1 },
  { f: "control/ExportControl/index.ts", n: 1 },
  // Tolerant label-config parse: the object shape and color are checked,
  // field-level coercion is the applier's (`applyStyleLabelState`) — the
  // cast says "reader validates". See `parseLabel`.
  { f: "control/LayerControl/domain/dimensionVocabulary.ts", n: 1 },
] as const;
const NARROW_CAST_RE = /\bas\s+unknown\s+as\b|\bas\s+never\b/g;

/** Raw-text prefilter for the two narrow-cast shapes (same gap rule). */
const hasNarrowCast = (source: string): boolean =>
  hasTokenSequence(source, /\bas\b/g, ["unknown", "as"]) ||
  hasTokenSequence(source, /\bas\b/g, ["never"]);

/** The double assertions the production tree actually holds, by repo path. */
const narrowCastHits = (): Map<string, number> =>
  new Map(
    files
      .map(f => ({
        f: rel(f),
        n: matchesIn(f, NARROW_CAST_RE, "code", hasNarrowCast),
      }))
      .filter(x => x.n > 0)
      .map(({ f, n }) => [f, n]),
  );

/** Allowance entries with no cast left — the direction found ⊆ allowed cannot
 *  see. A stale entry widens the budget for a site that no longer needs it. */
const staleAllowances = (
  allowed: ReadonlyArray<{ f: string; n: number }>,
  found: Map<string, number>,
  prefix = "foliplus/js/",
): string[] => allowed.map(({ f }) => `${prefix}${f}`).filter(f => !found.has(f));

// P3 as never burn-down baseline (test/js): delete entries as batches reach 0;
// entries with zero casts left fail stale.
//
// `as never` is a text property like `as any` above, so the count comes from the
// same code surface and raw prefilter instead of a second scanner. Unlike
// `as any`, an `as never` in a test is not always an escape (an overload probe
// or a deliberately incomplete fixture can need one), so the rule is "no new
// ones": a file may not exceed its budget, and an entry whose casts are all
// gone fails stale. Counts are measured on the code surface, so a file that only
// mentions `as never` in prose or data does not need an entry.
const AS_NEVER = /\bas\s+never\b/g;
/** Raw-text prefilter for `as never`, same gap rule as `hasNarrowCast`. */
const hasAsNever = (source: string): boolean =>
  hasTokenSequence(source, /\bas\b/g, ["never"]);

/** Paths are repo-relative (`test/js/...`), the shape `rel` yields for the
 *  test-tree scan. Regenerate an entry only from its measured count. */
const AS_NEVER_BASELINE = [
  { f: "test/js/BaseControl.test.ts", n: 2 },
  { f: "test/js/control/HeatmapControl/index.test.ts", n: 7 },
  { f: "test/js/control/HeatmapControl/manager/composition.test.ts", n: 6 },
  { f: "test/js/control/HeatmapControl/manager/persistence.test.ts", n: 6 },
  { f: "test/js/control/HeatmapControl/manager/state.test.ts", n: 2 },
  { f: "test/js/control/HeatmapControl/render/canvas.test.ts", n: 14 },
  { f: "test/js/control/HeatmapControl/scan/data.test.ts", n: 20 },
  { f: "test/js/control/HeatmapControl/scan/extract.test.ts", n: 6 },
  { f: "test/js/control/LayerControl/controller.delete.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/controller.filter.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/controller.fixture.ts", n: 2 },
  { f: "test/js/control/LayerControl/controller.persistence.test.ts", n: 5 },
  { f: "test/js/control/LayerControl/controller.rollback.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/controller.standalone.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/controller.test.ts", n: 6 },
  { f: "test/js/control/LayerControl/controller.view.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/controller.write.test.ts", n: 16 },
  { f: "test/js/control/LayerControl/domain/attribution.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/domain/borderWrite.test.ts", n: 7 },
  { f: "test/js/control/LayerControl/domain/labelWrite.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/domain/layerIntentStore.test.ts", n: 7 },
  { f: "test/js/control/LayerControl/domain/orchestration.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/domain/orderCommand.test.ts", n: 6 },
  { f: "test/js/control/LayerControl/domain/styleQuery.provenance.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/domain/styleWrite.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/label/index.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/apply.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/fixture.ts", n: 2 },
  { f: "test/js/control/LayerControl/ui/index.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/lifecycle.teardown.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/listPanel/drag.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/ui/listPanel/list.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/listPanel/rowFrame.test.ts", n: 6 },
  { f: "test/js/control/LayerControl/ui/listPanel/rowPatch.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/listPanel/rowView.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/listPanel/visibility.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/ui/listPanel/visibility.version.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/overlayPanel/menu.delete.test.ts", n: 9 },
  { f: "test/js/control/LayerControl/ui/overlayPanel/menu.dispatch.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/state.fixture.ts", n: 2 },
  { f: "test/js/control/LayerControl/ui/state.persist.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/ui/style/fill.apply.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/style/fill.option.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/ui/style/fill.panel.test.ts", n: 12 },
  { f: "test/js/control/LayerControl/ui/style/fill.style.test.ts", n: 5 },
  { f: "test/js/control/LayerControl/ui/style/fill.test.ts", n: 6 },
  { f: "test/js/control/LayerControl/ui/style/fillValue.mode.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/style/fillValue.test.ts", n: 2 },
  { f: "test/js/control/LayerControl/ui/style/index.border.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/style/index.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/style/originalDetail.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/ui/style/registry.intent.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/style/registry.test.ts", n: 41 },
  { f: "test/js/control/LayerControl/ui/style/size.test.ts", n: 1 },
  { f: "test/js/control/LayerControl/ui/style/strokeValue.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/style/styleBag.test.ts", n: 4 },
  { f: "test/js/control/LayerControl/ui/style/valuePaint.test.ts", n: 3 },
  { f: "test/js/control/LayerControl/ui/style/zoomRange.test.ts", n: 8 },
  { f: "test/js/control/LocateControl/config.type.test.ts", n: 1 },
  { f: "test/js/control/MeasureControl/manager/index.filter.test.ts", n: 1 },
  { f: "test/js/control/MeasureControl/manager/index.persistence.test.ts", n: 5 },
  { f: "test/js/core/event/eventBus.test.ts", n: 3 },
  { f: "test/js/core/geocode/geocoder.share.test.ts", n: 1 },
  { f: "test/js/core/geocode/nominatim.test.ts", n: 2 },
  { f: "test/js/core/geocode/providerConfig.test.ts", n: 1 },
  { f: "test/js/core/geocode/util.test.ts", n: 1 },
  { f: "test/js/core/interaction/interactionManager.test.ts", n: 1 },
  { f: "test/js/core/layer/api.test.ts", n: 1 },
  { f: "test/js/core/layer/command/dimensionRegistry.test.ts", n: 1 },
  { f: "test/js/core/layer/command/operation.aggregate.test.ts", n: 1 },
  { f: "test/js/core/layer/model/doc.edge.test.ts", n: 5 },
  { f: "test/js/core/layer/query/api.test.ts", n: 2 },
  { f: "test/js/core/layer/resolve/folderView.test.ts", n: 1 },
  { f: "test/js/core/layer/runtime/filterRuntime.change.test.ts", n: 3 },
  { f: "test/js/core/layer/runtime/filterRuntime.persistence.test.ts", n: 24 },
  { f: "test/js/core/layer/runtime/filterRuntime.test.ts", n: 39 },
  { f: "test/js/core/layer/runtime/filterStore.test.ts", n: 21 },
  { f: "test/js/core/layer/runtime/layerFactory.canvas.test.ts", n: 13 },
  { f: "test/js/core/layer/runtime/layerSurface.capabilities.test.ts", n: 1 },
  { f: "test/js/core/mapApi.test.ts", n: 6 },
  { f: "test/js/core/overlay/hint.test.ts", n: 8 },
  { f: "test/js/core/persistence/kernel.test.ts", n: 2 },
  { f: "test/js/core/persistence/record.ownership.test.ts", n: 4 },
  { f: "test/js/core/value/classify.test.ts", n: 5 },
  { f: "test/js/core/value/valueKind.test.ts", n: 1 },
  { f: "test/js/filterStore.fixture.ts", n: 6 },
  { f: "test/js/guard/intent-axis-typed-read.test.ts", n: 1 },
  { f: "test/js/guard/invariant-registry.test.ts", n: 3 },
  { f: "test/js/guard/label-write-funnel.test.ts", n: 3 },
  { f: "test/js/guard/layer-kind-vocabulary.test.ts", n: 2 },
  { f: "test/js/guard/row-order-invariance.test.ts", n: 1 },
  { f: "test/js/script/build/codecov-bundle-report.test.ts", n: 1 },
  { f: "test/js/script/build/codecov-bundle-upload.test.ts", n: 3 },
  { f: "test/js/ui/label/labelControl.test.ts", n: 1 },
  { f: "test/js/ui/listbox/dropdown.test.ts", n: 3 },
  { f: "test/js/ui/listbox/listbox.fixture.ts", n: 2 },
] as const;

/** The `as never` casts the test tree actually holds, by repo path. */
const asNeverCountOf = (file: string): number =>
  matchesIn(file, AS_NEVER, "code", hasAsNever);
const asNeverHits = (): Map<string, number> =>
  new Map(
    testFiles
      .map(f => ({ f: rel(f), n: asNeverCountOf(f) }))
      .filter(x => x.n > 0)
      .map(({ f, n }) => [f, n]),
  );

describe("production type-system bypasses", () => {
  it("scans a non-trivial production tree", () => {
    expect(files.length).toBeGreaterThanOrEqual(80);
  });

  for (const { name, re, surface, prefilter } of BANNED) {
    it(`contains no ${name}`, () => {
      const hits = files
        .map(f => ({ f, n: matchesIn(f, re, surface, prefilter) }))
        .filter(x => x.n > 0);
      expect(hits, hits.map(h => `${rel(h.f)}: ${h.n}`).join("\n")).toEqual([]);
    });
  }

  it("keeps double assertions to the known narrow-cast sites", () => {
    // Each entry is the number of double assertions that site is allowed to
    // hold. A new one anywhere in the tree fails this.
    const allowed = new Map(NARROW_CASTS.map(({ f, n }) => [`foliplus/js/${f}`, n]));
    const found = narrowCastHits();
    const problems: string[] = [];
    for (const [f, n] of found) {
      if (!allowed.has(f)) problems.push(`${f}: ${n} (no allowance)`);
      else if (n > allowed.get(f)!) problems.push(`${f}: ${n} > ${allowed.get(f)}`);
    }
    expect(problems).toEqual([]);
  });

  it("leaves no stale narrow-cast allowance", () => {
    // The other direction: an entry must still describe a cast that exists.
    // Without it, a refactor that removes a cast leaves its allowance behind
    // and the one-way check above cannot see the slack — the next cast added
    // at that path would be silently free.
    const stale = staleAllowances(NARROW_CASTS, narrowCastHits());
    expect(
      stale,
      `stale narrow-cast allowances (no cast left — delete the entry): ${stale.join(", ")}`,
    ).toEqual([]);
  });

  // CONFIG ↔ Python parity moved to test/python/_config_schema/test_export.py — the
  // JS side of that check was driving a Python subprocess per CI run, which
  // is what the build itself was pulling Python in for. Same assertions,
  // now in pytest where foliplus is already importable.

  it("test/js/tsconfig.json extends the production program", () => {
    expect(extendsProduction(JSON.parse(stripJsonComments(testTsconfig)))).toBe(true);
  });

  it("test/js/tsconfig.json does not relax strictness", () => {
    expect(relaxesStrictness(JSON.parse(stripJsonComments(testTsconfig)))).toBe(false);
  });

  for (const [label, raw] of [
    ["tsconfig.json", prodTsconfig],
    ["test/js/tsconfig.json", testTsconfig],
  ] as const) {
    it(`${label} pins the ambient declaration instead of globbing *.d.ts`, () => {
      // Every global in foliplus/js/type/global.d.ts (`map`, `CONFIG`, `L`,
      // `MapFoliplus`) is reachable only because the file is listed in `include`.
      // Nothing imports it, so a glob that stops matching silently drops every
      // global at once. Listing it explicitly is a review gate: adding a new
      // ambient declaration must be a deliberate edit.
      // Exactly one, and named rather than globbed — a `**/*.d.ts` pattern is
      // what originally let this drift.
      expect(ambientIncludeProblems(JSON.parse(stripJsonComments(raw)))).toEqual([]);
    });
  }
});

describe("test type-system bypasses", () => {
  it("scans a non-trivial test tree", () => {
    expect(testFiles.length).toBeGreaterThanOrEqual(500);
  });

  it("contains no `as any`", () => {
    const hits = testFiles
      .map(f => ({ f, n: matchesIn(f, AS_ANY, "code", hasAsAnyToken) }))
      .filter(x => x.n > 0);
    expect(hits, hits.map(h => `${rel(h.f)}: ${h.n}`).join("\n")).toEqual([]);
  });

  it("keeps test-tree `as never` casts within the burn-down baseline", () => {
    // Two-way like NARROW_CASTS: a file may not exceed its budget (a new cast
    // in a listed file or an unlisted file fails), and the stale test below
    // owns the other direction. Fewer casts than the budget is allowed while a
    // burn-down batch lands; the entry is deleted once the file reaches 0.
    // Keyed by plain string: the table is `as const`, so the map would otherwise
    // narrow its keys to the literal union and reject the scanned paths.
    const allowed = new Map<string, number>(
      AS_NEVER_BASELINE.map(({ f, n }): [string, number] => [f, n]),
    );
    const found = asNeverHits();
    const problems: string[] = [];
    for (const [f, n] of found) {
      if (!allowed.has(f)) problems.push(`${f}: ${n} (no allowance)`);
      else if (n > allowed.get(f)!) problems.push(`${f}: ${n} > ${allowed.get(f)}`);
    }
    expect(problems).toEqual([]);
  });

  it("leaves no stale `as never` baseline entry", () => {
    // The other direction: an entry must still describe a cast that exists, or
    // a cleared file leaves budget behind for the next cast added there.
    const stale = staleAllowances(AS_NEVER_BASELINE, asNeverHits(), "");
    expect(
      stale,
      `stale as-never baseline entries (no cast left — delete the entry): ${stale.join(", ")}`,
    ).toEqual([]);
  });

  it("scans the test tree for as never with a real floor", () => {
    // A walker that returns nothing makes both directions above green, so pin
    // the tree size and keep the burn-down table non-empty until it reaches 0.
    expect(testFiles.length).toBeGreaterThanOrEqual(800);
    expect(AS_NEVER_BASELINE.length).toBeGreaterThan(0);
  });
});

// Teeth: the surface split is what makes the two checks agree with their
// subjects. Each case is a real shape — prose in a comment, data in a string,
// code in a template interpolation — and a regression to raw-text scanning
// turns the false-positive cases red while the escape cases stay green.
// Derived from BANNED, not restated: a directive pattern change must reach the
// teeth, or they would keep testing a stale copy.
/** One regex per comment-surface entry, each kept with its own flags: joining
 *  their sources into one pattern drops per-entry flags and renumbers capture
 *  groups, so a backreference in one entry could resolve inside another. */
const TS_DIRECTIVES: readonly RegExp[] = BANNED.filter(
  p => p.surface === "comments",
).map(p => p.re);
const countDirectives = (
  source: string,
  patterns: readonly RegExp[] = TS_DIRECTIVES,
): number =>
  patterns.reduce((n, re) => {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    return (
      n +
      (sourceViews(source).comments.match(new RegExp(re.source, flags)) || []).length
    );
  }, 0);
const countOn = (source: string, re: RegExp, surface: Surface = "code"): number =>
  (sourceViews(source)[surface].match(re) || []).length;

describe("bypass scan teeth", () => {
  it("finds a real `as any` escape", () => {
    expect(countOn("const x = y as any;", AS_ANY)).toBe(1);
  });

  it("counts a widened `as any[]` and points the exception at NARROW_CASTS", () => {
    // `any` followed by `[` still ends on a word boundary, so the banned
    // pattern catches the widened form too. This is deliberate: a legitimate
    // need is rewritten as a double assertion, which the narrow-cast table
    // governs, never exempted by loosening the banned pattern.
    expect(countOn("const x = y as any[];", AS_ANY)).toBe(1);
    expect(countOn("const x = y as unknown as Row[];", AS_ANY)).toBe(0);
    expect(countOn("const x = y as unknown as Row[];", NARROW_CAST_RE)).toBe(1);
  });

  it("ignores `as any` in line and block comments", () => {
    expect(countOn("// treat it as any other row\nconst x = y;", AS_ANY)).toBe(0);
    expect(countOn("/* as any other row */\nconst x = y;", AS_ANY)).toBe(0);
  });

  it("keeps `as any[]` inside the conservative as-any match", () => {
    // Deliberate: an array cast is still an `as any` escape, so the pattern does
    // not try to exclude the `[]` suffix. Narrowing it would need the explicit,
    // countable allowance BANNED's comment describes - this pin turns such a
    // silent narrowing red.
    expect(countOn("const x = y as any[];", AS_ANY)).toBe(1);
    // Same word-boundary effect for a type argument and an indexed access:
    // `<` and `[` are non-word characters, so both stay inside the match.
    expect(countOn("const x = y as any<Row>;", AS_ANY)).toBe(1);
    expect(countOn("const x = y as any[number];", AS_ANY)).toBe(1);
  });

  it("ignores `as any` in strings, regexes and plain templates", () => {
    expect(countOn('const s = "as any";', AS_ANY)).toBe(0);
    expect(countOn("const s = 'as any';", AS_ANY)).toBe(0);
    expect(countOn("const re = /as any/;", AS_ANY)).toBe(0);
    expect(countOn("const t = `as any`;", AS_ANY)).toBe(0);
  });

  it("keeps the code inside a template interpolation", () => {
    expect(countOn("const t = `before ${y as any} after`;", AS_ANY)).toBe(1);
  });

  it("does not let a comment between the tokens hide a cast", () => {
    expect(countOn("const x = y as /* nothing */ any;", AS_ANY)).toBe(1);
  });

  it("blanks comments on the code surface instead of dropping or leaking them", () => {
    // Reverse teeth for the comment stripper itself: the code surface must be
    // offset-preserving and space-only where a comment was. A regression from
    // `pushBlanked(code, text)` to `code.push(text)` leaks the comment text
    // (and a drop would shift every later offset), so both are asserted here
    // directly instead of relying on a count assertion to notice.
    const src = "const a = 1; // note\nconst b = 2; /* more */ const c = 3;";
    const code = sourceViews(src).code;
    expect(code.length).toBe(src.length);
    expect(code.split("\n")).toHaveLength(src.split("\n").length);
    expect(code).not.toContain("note");
    expect(code).not.toContain("more");
    expect(code).toContain("const b = 2;");
    expect(code).toContain("const c = 3;");
    // The comments surface keeps the text and blanks the code.
    const comments = sourceViews(src).comments;
    expect(comments).toContain("note");
    expect(comments).toContain("more");
    expect(comments).not.toContain("const a = 1;");
  });

  it("masks a regex body holding a comment marker", () => {
    // A regex literal is data on BOTH surfaces: its body can spell a comment
    // opener (/\\/\\// holds "//"), and if the mask misses it the comment
    // scanner swallows the real cast that follows on the same line.
    const regex = "const re = /\\/\\//; const x = y as any;";
    expect(sourceViews(regex).comments.trim()).toBe("");
    expect(countOn(regex, AS_ANY)).toBe(1);
  });

  it("matches @ts-* directives in comments only", () => {
    expect(countDirectives("// @ts-ignore\nconst x = y;")).toBe(1);
    expect(countDirectives("/* @ts-nocheck */")).toBe(1);
    expect(countDirectives('const s = "@ts-ignore";')).toBe(0);
    expect(countDirectives("const re = /@ts-ignore/;")).toBe(0);
  });

  it("keeps each directive's own flags and capture groups", () => {
    // A per-entry flag or backreference is what a joined source would lose:
    // /@ts-ignore/i must stay case-insensitive, and (a)\1 must keep referring
    // to its own group even when another entry declares one first.
    expect(countDirectives("// @TS-IGNORE", [/@ts-ignore/i])).toBe(1);
    expect(countDirectives("// aa", [/x(y)/, /(a)\1/])).toBe(1);
  });

  it("ignores a narrow cast described in a comment", () => {
    expect(
      countOn("// narrow it as unknown as Row\nconst x = y;", NARROW_CAST_RE),
    ).toBe(0);
    expect(countOn("const x = y as unknown as Row;", NARROW_CAST_RE)).toBe(1);
    // A real cast with a trailing comment stays one hit. The second case repeats
    // the pattern inside the comment, so code that leaked comment text into the
    // code surface reports two, and a surface swap reports zero.
    expect(countOn("const x = y as unknown as Row; // narrow ok", NARROW_CAST_RE)).toBe(
      1,
    );
    expect(countOn("const x = y as unknown as Row; // as never", NARROW_CAST_RE)).toBe(
      1,
    );
    // Reverse teeth: the comment surface keeps the text the code surface
    // blanks. A leak of comment text into code makes the first count 1, and a
    // comments surface that were blanked too makes the second 0 - either break
    // is visible instead of silently passing.
    expect(countOn("const x = y; // as unknown as Row", NARROW_CAST_RE)).toBe(0);
    expect(
      countOn("const x = y; // as unknown as Row", NARROW_CAST_RE, "comments"),
    ).toBe(1);
  });

  it("counts `as never` on the code surface only", () => {
    expect(countOn("const x = y as never;", AS_NEVER)).toBe(1);
    // Nested casts count each: the inner object and the outer call.
    expect(countOn("wrap({ a: 1 } as never) as never;", AS_NEVER)).toBe(2);
    expect(countOn("// keep as never\nconst x = y;", AS_NEVER)).toBe(0);
    expect(countOn("/* as never */\nconst x = y;", AS_NEVER)).toBe(0);
    expect(countOn('const s = "as never";', AS_NEVER)).toBe(0);
    expect(countOn("const t = `as never`;", AS_NEVER)).toBe(0);
  });

  it("flags a stale as-never entry, never a live one", () => {
    const live = new Map([["test/js/a.test.ts", 1]]);
    expect(staleAllowances([{ f: "test/js/a.test.ts", n: 1 }], live, "")).toEqual([]);
    expect(
      staleAllowances(
        [
          { f: "test/js/a.test.ts", n: 1 },
          { f: "test/js/b.test.ts", n: 1 },
        ],
        live,
        "",
      ),
    ).toEqual(["test/js/b.test.ts"]);
  });

  it("never lets the raw prefilter hide a real match", () => {
    // as never shares the prefilter gap rule with the narrow-cast shapes.
    for (const source of [
      "const x = y as never;",
      "const x = y\n  as\n  never;",
      "const x = y as /* comment */ never;",
    ]) {
      expect((sourceViews(source).code.match(AS_NEVER) || []).length).toBe(1);
      expect(hasAsNever(source), source).toBe(true);
    }
    // The prefilter is a superset: every synthetic source whose masked surface
    // holds a banned pattern must also pass the cheap check that decides
    // whether the file gets parsed at all.
    const samples = [
      "const x = y as any;",
      "const x = y as /* comment */ any;",
      "const x = y\n  as\n  any;",
      "// @ts-ignore\nconst x = y;",
      "/* @ts-expect-error */\nconst x = y;",
      "// @ts-nocheck\n",
      "const x = y as unknown as Row;",
      "const x = y as never;",
    ];
    for (const source of samples) {
      const views = sourceViews(source);
      for (const { re, surface, prefilter } of BANNED) {
        const hits = (views[surface].match(re) || []).length;
        if (hits > 0) expect(prefilter(source), source).toBe(true);
      }
      if ((views.code.match(NARROW_CAST_RE) || []).length > 0) {
        expect(hasNarrowCast(source), source).toBe(true);
      }
    }
  });

  it("parses only the files that can hold a banned pattern", () => {
    // Regression pin for the cheap prefilter itself: run every pattern over the
    // real tree with cold caches and count the ASTs that had to be built. The
    // narrow-cast allowlist is three files; a prefilter that always returns
    // true silently restores 316 parses (and the 20 s timeout) without failing
    // any content assertion, so the budget is asserted here instead of timed.
    viewCache.clear();
    rawCache.clear();
    parsedFiles = 0;
    for (const { re, surface, prefilter } of BANNED) {
      for (const f of files) matchesIn(f, re, surface, prefilter);
    }
    narrowCastHits();
    expect(
      parsedFiles,
      `parsed ${parsedFiles}/${files.length} files — the prefilter is not filtering`,
    ).toBeLessThanOrEqual(10);
  });

  it("documents the deliberate $ adjacency gap", () => {
    // The prefilter treats `$` as a word char; the judgment regexes use `\b`,
    // where `$` is a non-word char. `y as any$Foo` therefore matches the raw
    // regex but is not an `as any` escape (the type is `any$Foo`). The prefilter
    // rejects it on purpose; this pins the difference so a future `\b`-based
    // rewrite does not silently start parsing every file to chase it.
    const source = "const x = y as any$Foo;";
    expect((sourceViews(source).code.match(AS_ANY) || []).length).toBe(1);
    expect(hasTokenSequence(source, /\bas\b/g, ["any"])).toBe(false);
  });

  it("masks a literal that holds a comment marker", () => {
    // A string or template body holding // or /* must stay a literal. If the
    // mask misses it, the comment scanner opens a comment at that marker and
    // swallows the real cast that follows on the same line.
    expect(countOn('const s = "//"; const x = y as any;', AS_ANY)).toBe(1);
    expect(countOn('const s = "/*"; const x = y as any;', AS_ANY)).toBe(1);
    expect(countOn("const t = `//`; const x = y as any;", AS_ANY)).toBe(1);
    // The same marker in a literal is not a comment for the directive surface.
    expect(countDirectives('const s = "// @ts-ignore";')).toBe(0);
  });

  it("masks exactly the literal span, not its neighbours", () => {
    const source = 'const s = "ab"; const x = y as any;';
    const mask = literalMask(source);
    const start = source.indexOf('"');
    const stop = source.indexOf('"', start + 1) + 1;
    expect(mask[0], "code before the literal").toBe(0);
    expect(
      [...mask.slice(start, stop)].every(flag => flag === 1),
      "the literal",
    ).toBe(true);
    expect(mask[stop], "code after the literal").toBe(0);
  });

  it("flags a stale allowance, never a live one", () => {
    const live = new Map([["foliplus/js/core/mapApi.ts", 1]]);
    expect(staleAllowances([{ f: "core/mapApi.ts", n: 1 }], live)).toEqual([]);
    expect(
      staleAllowances(
        [
          { f: "core/mapApi.ts", n: 1 },
          { f: "control/LayerControl/ui/style/iconColor.ts", n: 1 },
        ],
        live,
      ),
    ).toEqual(["foliplus/js/control/LayerControl/ui/style/iconColor.ts"]);
  });
});

// Teeth for the tsconfig assertions: each predicate must reject the config it
// exists to catch. Without this, a predicate that stops rejecting anything
// still leaves the real-file assertions green, and the guard silently loses
// its teeth.
describe("tsconfig assertion teeth", () => {
  it("rejects a config that does not extend the production program", () => {
    expect(extendsProduction({ extends: "../../tsconfig.json" })).toBe(true);
    expect(extendsProduction({ extends: "./other.json" })).toBe(false);
    expect(extendsProduction({})).toBe(false);
  });

  it("rejects a config that turns strictness off", () => {
    expect(relaxesStrictness({ compilerOptions: { strict: false } })).toBe(true);
    // Inherited strictness is the normal shape: only an explicit false counts.
    expect(relaxesStrictness({ compilerOptions: {} })).toBe(false);
    expect(relaxesStrictness({})).toBe(false);
    expect(relaxesStrictness({ compilerOptions: { strict: true } })).toBe(false);
  });

  it("rejects a globbed, missing or renamed ambient declaration", () => {
    expect(ambientIncludeProblems({ include: ["**/*.d.ts"] })).toHaveLength(2);
    expect(
      ambientIncludeProblems({ include: ["foliplus/js/type/other.d.ts"] }),
    ).toHaveLength(1);
    expect(ambientIncludeProblems({})).toHaveLength(1);
    expect(
      ambientIncludeProblems({ include: ["foliplus/js/type/global.d.ts"] }),
    ).toEqual([]);
  });
});
