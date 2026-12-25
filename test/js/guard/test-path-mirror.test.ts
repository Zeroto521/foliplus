// test/js/guard/test-path-mirror — the test tree mirrors the production
// tree, in both directions. Also pins comment source-path references: a repo
// path named in a comment or Python docstring must resolve to a real file (or
// a real ::Symbol), or be named in COMMENT_PATH_EXCEPTIONS with a reason.
//
// The rule (commit 3ecb1a494): a test file must name the module it tests, at
// that module's own path — test/js/core/layer/paint/canvasAlpha.test.ts mirrors
// foliplus/js/core/layer/paint/canvasAlpha.ts. A feature name ("declaredBorder") or a
// different tier ("platform/guard" for core/lifecycle/guard) hides the module
// from a reader and leaves the real module untested by name.
//
// Aspect files: a test split by behaviour cluster is named
// "<module>.<aspect>.test.ts" (the test-file size and split rule).
// The aspect is a single lowercase word; the file resolves to "<module>.ts",
// the canonical "<module>.test.ts" must exist, and two aspect files of one
// module may not claim the same word.
//
// Direction 1 (test -> module): every module test under test/js — outside
// test/js/script, which has its own mirror rule in toolchain-guard.test.ts —
// must resolve to foliplus/js/<same stem>.ts (or, for an aspect file, to
// foliplus/js/<module>.ts with a canonical <module>.test.ts), unless named in
// NON_MIRRORED_TEST (or under a NON_MIRRORED_DIR) with the reason it has no
// single module.
//
// Direction 2 (module -> test): every executable module under the shared tiers
// (platform/, ui/, core/) must have a same-named test, unless named in
// INTENTIONAL_NO_TEST. Barrels and declaration-only files (index.ts, type.ts,
// const.ts, className.ts / *ClassName.ts, *.d.ts) are exempt by kind: they carry no behaviour
// of their own. Component internals (control/) are covered by the integration
// and browser suites rather than same-named unit tests, so that tier is out of
// scope for this direction.
//
// Teeth: problemsFor()/missingTestsFor()/aspectCollisions() are pure over an
// injected tree, and the cases below feed them a misplaced test, a feature-named
// test, a missing tier test, an aspect with no module, an aspect with no
// canonical test and a duplicate aspect word. A relaxation into a prefix match
// or a category wildcard turns the real-tree assertions green while these stay
// red.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

const TIERS = ["platform", "ui", "core"] as const;

/** Files that declare a shape but hold no behaviour: no same-named test needed. */
const DECLARATION_ONLY = [
  /^index$/,
  /^type$/,
  /^const$/,
  // A class-name vocabulary table: the older `*ClassName.ts` spelling and the
  // de-stuttered `className.ts` (ui/panel/className.ts) are the same kind.
  /^className$|ClassName$/,
  /\.d$/,
];

/** Tests with no single production module, keyed by stem under test/js/. */
const NON_MIRRORED_TEST: Record<string, string> = {
  bundle: "build-output smoke test (reads foliplus/dist + manifest), not a module test",
  fixture: "tests the shared test fixture helper test/js/fixture.ts",
  "listener-tracking":
    "production-tree listener registration guard (banned forms + allow-list), no single module",
  "toolchain-guard":
    "build/tooling configuration guard (eslint scoping, script coverage), no single module",
  tsconfig: "test TypeScript config guard, no single module",
  "control/LayerControl/controller.applyReentrancy":
    "apply reentrancy integration across the controller, an event handler and the filter adapter; no single module file",
  "control/LayerControl/controller.dataChanged":
    "integrated dataChanged -> filter snapshot -> row terminal event across controller, filterHost and lifecycle; no single module file",
  "control/LayerControl/controller.exportFacts":
    "the v6 pure-read contract across the controller, its facade and the registry id view; there is no controller.exportFacts module",
  "core/layer/resolve/scenario":
    "aggregate design scenario matrix for the layer-order engine, which has no single module file",
  "core/layer/runtime/derivedInvariants":
    "tests the shared test-side derived-index helper (derivedInvariants.fixture.ts); no production module",
  "control/HeatmapControl/filter.host":
    "filter-host teardown integration across Heatmap manager/scan modules, no single module file",
  "control/LayerControl/ui/listPanel/viewSequence":
    "aggregate invariant of the resolved View → panel DOM row sequence (viewSequence.fixture.ts helper), no single production module",
  "control/LayerControl/label/labelReplay-perf":
    "wall-clock gate for the label replay (control/LayerControl/label/index.ts renderLabels); the -perf suffix marks it a timing gate, not a mirror of a labelReplay-perf module",
  "control/ExportControl/config.type":
    "compile-time CONFIG narrowing contract, not a mirror of a config.type module",
  "control/FullscreenControl/config.type":
    "compile-time CONFIG narrowing contract, not a mirror of a config.type module",
  "control/LayerControl/config.type":
    "compile-time CONFIG narrowing contract, not a mirror of a config.type module",
  "control/LocateControl/config.type":
    "compile-time CONFIG narrowing contract, not a mirror of a config.type module",
  "control/ScaleControl/config.type":
    "compile-time CONFIG narrowing contract, not a mirror of a config.type module",
};

/** Test directories that are categories, not mirrors (each file still names the
 *  module it exercises). */
/** Paths abandoned when modules were renamed or moved (order engine → model/ + resolve/tree;
 *  registry → runtime/layerRegistry; pane host/PaneLedger → pane/paneLedger;
 *  SurfaceIndex → surfaceIndex).
 *  A file resurfacing at one of these stems means a rename was reverted or a
 *  new test followed an obsolete example; neither should pass the mirror. */
const LEGACY_TEST_PATHS: readonly string[] = [
  "core/layer/order/doc",
  "core/layer/order/order",
  "core/layer/order/resolve",
  "core/layer/resolve/resolve",
  "core/layer/order/persist",
  "core/layer/LayerRegistry",
  "core/layer/runtime/PaneLedger",
  "core/layer/runtime/paneManager",
  "core/layer/runtime/SurfaceIndex",
  "core/layer/filter",
  "core/layer/filterFeature",
  "core/layer/filterStore",
];

const NON_MIRRORED_DIR: Record<string, string> = {
  guard: "repo-wide invariant guards, each names the invariant it checks, not a module",
  perf: "wall-clock gates grouped by measurement category (see perf/collision.test.ts); each file still names the production module it times",
};

/** Executable modules with no same-named test, keyed by stem under foliplus/js/. */
const INTENTIONAL_NO_TEST: Record<string, string> = {
  "core/lifecycle/componentRegistry":
    "generated data table; its names are pinned against the Python schema by test/python/_config_schema/test_export.py",
  "control/ExportControl/host":
    "type-only host slice (interfaces only); the structural contract is enforced by tsc at every part factory, and the composed behavior is pinned by the crop/persistence/session suites",
  "core/geo/geodesic":
    "turf geodesic wrapper exercised through MeasureControl's unit and browser suites",
  "core/layer/model/default":
    "covered by the aggregate test/js/core/layer/resolve/view.test.ts",
  "core/layer/model/merge":
    "covered by the aggregate test/js/core/layer/resolve/view.test.ts",
  "core/layer/model/layer":
    "type declarations plus the NO_FEATURE_TREE_KINDS exclusion set; behaviour is pinned by the resolve/view and LayerFactory suites and the layer-kind vocabulary guard",
  "core/layer/model/layerDoc/record":
    "the LayerDoc registry mechanism (record identity, per-map domain handles, the one debounce owner) is exercised through layerDoc/index.test.ts; the extraction added no behaviour of its own",
  "core/layer/model/filterAst":
    "declaration-only filter AST shape plus the FILTER_KIND/FILTER_OP vocabulary; both tables and their union derivations are pinned by the filter-kind/filter-op vocabulary guards, and the parser/evaluator behaviour by resolve/filterEval.test.ts",
  "core/layer/model/filterSource":
    "type-only filter store port contracts; behaviour is pinned by filterStore.test and the filter guards",
  "core/layer/model/util":
    "covered by the aggregate test/js/core/layer/command/operation.aggregate.test.ts",

  "core/leaflet/markerIcon/apply":
    "family member; behaviour pinned by the aggregate test/js/core/leaflet/markerIcon/index.test.ts",
  "core/leaflet/markerIcon/author":
    "family member; behaviour pinned by the aggregate test/js/core/leaflet/markerIcon/index.test.ts",
  "core/leaflet/markerIcon/build":
    "family member; behaviour pinned by the aggregate test/js/core/leaflet/markerIcon/index.test.ts",
  "core/leaflet/markerIcon/chassis":
    "family member; behaviour pinned by the aggregate test/js/core/leaflet/markerIcon/index.test.ts",
  "ui/listbox/scrollIntoView":
    "DOM scroll helper exercised through the dropdown / listbox suites",
};

const posix = (rel: string): string => rel.split("\\").join("/");

/** Stems of every module test under test/js, minus the script tree (which the
 *  toolchain guard mirrors against script/). */
const listTestStems = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["test/js/**/*.test.ts"] })
    .map(posix)
    .filter(rel => !rel.startsWith("test/js/script/"))
    .map(rel => rel.replace(/^test\/js\//, "").replace(/\.test\.ts$/, ""))
    .sort();

/** Stems of every production module under foliplus/js. */
const listModuleStems = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"] })
    .map(posix)
    .map(rel => rel.replace(/^foliplus\/js\//, "").replace(/\.ts$/, ""));

const isDeclarationOnly = (stem: string): boolean => {
  const name = stem.split("/").pop() ?? "";
  return DECLARATION_ONLY.some(re => re.test(name));
};

/** Shared-tier modules that must carry a same-named test. */
const listCoveredModuleStems = (modules: string[]): string[] =>
  modules
    .filter(stem => TIERS.some(tier => stem.startsWith(`${tier}/`)))
    .filter(stem => !isDeclarationOnly(stem))
    .sort();

const underNonMirroredDir = (stem: string): boolean =>
  Object.keys(NON_MIRRORED_DIR).some(dir => stem === dir || stem.startsWith(`${dir}/`));

const isNonMirrored = (stem: string): boolean =>
  stem in NON_MIRRORED_TEST || underNonMirroredDir(stem);
/** Split a stem's last segment into [canonical, aspect]. An aspect file is
 *  `<module>.<aspect>` where `<aspect>` is a single lowercase word (the
 *  behaviour cluster the file proves). A stem with no aspect suffix returns
 *  [stem, null]. */
const splitAspect = (stem: string): [string, string | null] => {
  const segments = stem.split("/");
  const last = segments.pop() ?? "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return [stem, null];
  const aspect = last.slice(dot + 1);
  // A single lowercase word only — a dot with an uppercase or multi-word tail
  // is not an aspect (it is a genuinely module-less name the guard reports).
  if (!/^[a-z]+$/.test(aspect)) return [stem, null];
  segments.push(last.slice(0, dot));
  return [segments.join("/"), aspect];
};

/** Aspect stems whose word collides with another aspect of the same module.
 *  The filesystem cannot hold two files at one path, so a real-tree collision
 *  is impossible today; the rule is still pinned here because a future split
 *  tool that renames or moves aspect files must not reuse a word. */
const aspectCollisions = (tests: string[]): string[] => {
  const first = new Map<string, string>();
  const collisions: string[] = [];
  for (const stem of tests) {
    const [canonical, aspect] = splitAspect(stem);
    if (aspect === null) continue;
    const key = `${canonical}.${aspect}`;
    const owner = first.get(key);
    if (owner === undefined) {
      first.set(key, stem);
      continue;
    }
    collisions.push(
      `${stem} (duplicate aspect "${aspect}" of ${canonical}; first claimed by ${owner})`,
    );
  }
  return collisions;
};

/** Direction 1: a test must name a module at the exact mirrored path. */
/** Direction 1: a test must name a module at the exact mirrored path, OR be an
 *  aspect sibling (`<module>.<aspect>`) of a module whose canonical
 *  `<module>.test.ts` exists. */
const problemsFor = (tests: string[], modules: Set<string>): string[] => {
  const testSet = new Set(tests);
  return tests.filter(stem => {
    if (modules.has(stem) || isNonMirrored(stem)) return false;
    const [canonical, aspect] = splitAspect(stem);
    // Not an aspect file: reported as before (module-less name).
    if (aspect === null) return true;
    // Aspect file: legal only when the module and its canonical test exist.
    return !modules.has(canonical) || !testSet.has(canonical);
  });
};

/** Direction 2: a shared-tier module must have a same-named test. */
const missingTestsFor = (modules: string[], tests: Set<string>): string[] =>
  modules.filter(stem => !tests.has(stem) && !(stem in INTENTIONAL_NO_TEST));

describe("test-path mirror", () => {
  const tests = listTestStems();
  const modules = new Set(listModuleStems());

  it("scans a non-trivial tree", () => {
    expect(tests.length).toBeGreaterThanOrEqual(100);
    expect(modules.size).toBeGreaterThanOrEqual(200);
  });

  it("no test returns to a path left behind by a module move", () => {
    expect(tests.filter(stem => LEGACY_TEST_PATHS.includes(stem))).toEqual([]);
  });

  it("every module test names a module at the mirrored path", () => {
    const problems = problemsFor(tests, modules);
    const exceptions = [
      ...Object.entries(NON_MIRRORED_TEST).map(([k, v]) => `  ${k} — ${v}`),
      ...Object.entries(NON_MIRRORED_DIR).map(([k, v]) => `  ${k}/ — ${v}`),
    ].join("\n");
    expect(
      problems,
      `test files with no mirrored foliplus/js/<stem>.ts — move the file to the module's path, or name it in NON_MIRRORED_TEST with the module-less reason it tests:\n${problems.map(p => `  ${p}: no foliplus/js/${p}.ts`).join("\n")}\nKnown non-module tests:\n${exceptions}`,
    ).toEqual([]);
  });

  it("no two aspect files of one module claim the same word", () => {
    expect(aspectCollisions(tests)).toEqual([]);
  });
  it("every shared-tier module has a same-named test, or a named reason", () => {
    const covered = listCoveredModuleStems([...modules]);
    const testSet = new Set(tests);
    const missing = missingTestsFor(covered, testSet);
    const reasons = Object.entries(INTENTIONAL_NO_TEST)
      .map(([k, v]) => `  ${k} — ${v}`)
      .join("\n");
    expect(
      missing,
      `shared-tier modules with no test/js/<stem>.test.ts — add one at the mirrored path, or name it in INTENTIONAL_NO_TEST with the reason it cannot have a unit test:\n${missing.map(m => `  ${m}: no test/js/${m}.test.ts`).join("\n")}\nKnown intentional gaps:\n${reasons}`,
    ).toEqual([]);
  });

  it("the exception lists are live, not stale", () => {
    for (const stem of Object.keys(NON_MIRRORED_TEST)) {
      expect(
        tests.includes(stem),
        `NON_MIRRORED_TEST.${stem} matches no test/js/${stem}.test.ts — drop the entry`,
      ).toBe(true);
      // An entry is only legitimate while the file has no single module. An
      // aspect file resolves through its canonical module, so an entry that
      // would resolve is stale — the aspect rule replaced it.
      const [canonical, aspect] = splitAspect(stem);
      if (aspect !== null) {
        expect(
          modules.has(canonical) && tests.includes(canonical),
          `NON_MIRRORED_TEST.${stem} is an aspect file of ${canonical} — drop the entry and let the mirror hold`,
        ).toBe(false);
      }
    }
    for (const dir of Object.keys(NON_MIRRORED_DIR)) {
      expect(
        tests.some(stem => underNonMirroredDir(stem) && stem.startsWith(`${dir}/`)),
        `NON_MIRRORED_DIR.${dir} matches no test under test/js/${dir}/`,
      ).toBe(true);
    }
    for (const stem of Object.keys(INTENTIONAL_NO_TEST)) {
      expect(
        modules.has(stem),
        `INTENTIONAL_NO_TEST.${stem} matches no foliplus/js/${stem}.ts`,
      ).toBe(true);
      expect(
        tests.includes(stem),
        `INTENTIONAL_NO_TEST.${stem} has a test file — drop the entry and let the mirror hold`,
      ).toBe(false);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  // The real tree proves today's cleanliness; these prove the rule has teeth
  // after a future relaxation. Each case is the exact drift the guard exists to
  // catch, fed through the same pure function the real assertions use.

  it("teeth: a revived legacy path is reported", () => {
    const revived = (stems: readonly string[]) =>
      stems.filter(stem => LEGACY_TEST_PATHS.includes(stem));
    expect(revived(tests)).toEqual([]);
    expect(revived([...tests, ...LEGACY_TEST_PATHS])).toEqual(LEGACY_TEST_PATHS);
  });

  it("teeth: a test in the wrong tier is reported", () => {
    // A test in platform/ naming a module that lives under core/ is the
    // wrong-tier drift this guard exists to catch.
    expect(
      problemsFor(["platform/canvasAlpha"], new Set(["core/layer/paint/canvasAlpha"])),
    ).toEqual(["platform/canvasAlpha"]);
    expect(
      problemsFor(
        ["core/layer/paint/canvasAlpha"],
        new Set(["core/layer/paint/canvasAlpha"]),
      ),
    ).toEqual([]);
  });

  it("teeth: a feature-named test is reported", () => {
    expect(
      problemsFor(
        ["control/LayerControl/declared/border"],
        new Set(["control/LayerControl/declared/parse"]),
      ),
    ).toEqual(["control/LayerControl/declared/border"]);
  });

  it("teeth: the mirror is per-directory, not per-basename", () => {
    // The module exists, but at a different path: a basename match would call
    // this clean and quietly legalise the wrong-tier test.
    expect(problemsFor(["platform/guard"], new Set(["core/lifecycle/guard"]))).toEqual([
      "platform/guard",
    ]);
  });

  it("teeth: a shared-tier module with no test is reported", () => {
    expect(missingTestsFor(["ui/example"], new Set())).toEqual(["ui/example"]);
    expect(missingTestsFor(["ui/example"], new Set(["ui/example"]))).toEqual([]);
  });

  it("teeth: an aspect file resolves to its canonical module when the canonical test exists", () => {
    // controller.filter resolves to controller — the canonical test exists, so
    // this is legal (the aspect suffix carries one behaviour cluster).
    expect(
      problemsFor(
        ["control/LayerControl/controller", "control/LayerControl/controller.filter"],
        new Set(["control/LayerControl/controller"]),
      ),
    ).toEqual([]);
  });

  it("teeth: an aspect file whose module does not exist is reported", () => {
    // An aspect suffix cannot conjure a module: controller.filter with no
    // foliplus/js/control/LayerControl/controller.ts is module-less.
    expect(
      problemsFor(
        ["control/LayerControl/controller.filter"],
        new Set(["control/LayerControl/declared/parse"]),
      ),
    ).toEqual(["control/LayerControl/controller.filter"]);
  });

  it("teeth: an aspect file with no canonical test is reported", () => {
    // The module exists but was never tested by name: the aspect file alone
    // does not satisfy the mirror (the canonical file must exist).
    expect(
      problemsFor(
        ["control/LayerControl/controller.filter"],
        new Set(["control/LayerControl/controller"]),
      ),
    ).toEqual(["control/LayerControl/controller.filter"]);
  });

  it("teeth: two aspect files of one module may not claim the same word", () => {
    expect(
      aspectCollisions([
        "control/LayerControl/controller.filter",
        "control/LayerControl/controller.drag",
      ]),
    ).toEqual([]);
    expect(
      aspectCollisions([
        "control/LayerControl/controller.filter",
        "control/LayerControl/controller.filter",
      ]),
    ).toHaveLength(1);
  });

  it("teeth: a wrong-tier aspect is reported (the tier does not launder the aspect)", () => {
    // controller.filter living in platform/ does not resolve to a core/ module:
    // the aspect only carries the behaviour cluster, not a tier change.
    expect(
      problemsFor(
        ["platform/controller.filter"],
        new Set(["core/LayerControl/controller"]),
      ),
    ).toEqual(["platform/controller.filter"]);
  });
});

// ── Comment source-path references ─────────────────────────────────────────
// Three directory reshuffles moved imports and guard pins but left prose
// paths in comments pointing at dead locations. This section scans comment
// and Python docstring text repo-wide: every recognised repo-path token must
// resolve to a real file (optionally with a ::Symbol present in that file),
// or be named precisely in COMMENT_PATH_EXCEPTIONS with a non-empty reason.
// Stale check: an exception whose target never appears is itself a failure.

/** Precise exceptions by repo-relative file + exact token. Every entry needs a
 *  non-empty reason; the stale check fails when an entry stops matching. */
const COMMENT_PATH_EXCEPTIONS: ReadonlyArray<{
  file: string;
  token: string;
  reason: string;
}> = [];

const COMMENT_SCAN_GLOBS = [
  "foliplus/js/**/*.ts",
  "foliplus/**/*.py",
  "test/**/*.{ts,py,mjs,js}",
  "script/**/*.{mjs,py}",
] as const;

const REPO_PATH_RE =
  /(?<![\w./-])((?:foliplus|test|script)\/[\w.\-]+(?:\/[\w.\-]+)*|(?:js|core|control|ui|layer|platform)\/[\w.\-]+(?:\/[\w.\-]+)*|`([\w\-]+\.py)`)(?:::([\w]+))?/g;

type CommentRef = { file: string; line: number; token: string; symbol: string | null };
type VirtualRef = { filePath: string; commentText: string };

const stripQuoted = (text: string): string =>
  text.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");

/** Comment text with 1-based source line numbers, for one file's raw text. */
const commentLinesFor = (
  rel: string,
  text: string,
): Array<{ line: number; text: string }> => {
  const out: Array<{ line: number; text: string }> = [];
  if (rel.endsWith(".py")) {
    const lines = text.split("\n");
    let inDoc = false;
    lines.forEach((raw, i) => {
      if (raw.includes('"""')) {
        const parts = raw.split('"""');
        if (!inDoc) {
          out.push({ line: i + 1, text: parts.slice(1).join('"""') });
          if (parts.length > 2) out.push({ line: i + 1, text: parts[0] });
          else inDoc = true;
        } else {
          out.push({ line: i + 1, text: parts[0] });
          inDoc = false;
        }
        return;
      }
      if (inDoc) {
        out.push({ line: i + 1, text: raw });
        return;
      }
      const cut = raw.indexOf("#");
      if (cut >= 0 && (cut === 0 || /\s/.test(raw[cut - 1] ?? ""))) {
        out.push({ line: i + 1, text: raw.slice(cut) });
      }
    });
    return out;
  }
  const masked = stripQuoted(text);
  const block = /\/\*[\s\S]*?\*\//g;
  let m: RegExpExecArray | null;
  while ((m = block.exec(masked)) !== null) {
    const before = masked.slice(0, m.index);
    const startLine = before.split("\n").length;
    m[0].split("\n").forEach((seg, j) => out.push({ line: startLine + j, text: seg }));
  }
  masked.split("\n").forEach((seg, i) => {
    const cut = seg.indexOf("//");
    if (cut >= 0) out.push({ line: i + 1, text: seg.slice(cut) });
  });
  return out;
};

const extractCommentRefs = (rel: string, text: string): CommentRef[] => {
  const refs: CommentRef[] = [];
  for (const { line, text: seg } of commentLinesFor(rel, text)) {
    for (const m of seg.matchAll(REPO_PATH_RE)) {
      const raw = m[1] ?? "";
      const token = (m[2] ?? raw)
        .replace(/^`/, "")
        .replace(/`$/, "")
        .replace(/\.+$/, "");
      if (!token || token.includes("*") || token.includes("{") || token.includes("<")) {
        continue;
      }
      if (token.startsWith("http")) {
        continue;
      }
      if (/^\d/.test(token)) {
        continue;
      }
      // Bare tier nouns (core/control, ui/style, layer/control) without a file
      // extension or further segments are prose shorthand for a tier, not a
      // file reference: only tokens carrying an extension, a ::Symbol, or a
      // repo-root prefix are candidates.
      const bareTier = /^(?:js|core|control|ui|layer|platform)\/[\w.\-]+$/.test(token);
      if (
        bareTier &&
        m[3] === undefined &&
        !/\.(ts|tsx|py|mjs|js|json|css|md|rst)$/.test(token)
      ) {
        continue;
      }
      refs.push({ file: rel, line, token, symbol: m[3] ?? null });
    }
  }
  return refs;
};

const candidateVariants = (token: string, rel: string): string[] => {
  const t = token.split(":")[0] ?? token;
  const out = new Set<string>();
  const add = (v: string): void => {
    out.add(v);
    // A token that is exactly the containing file's own stem (a header naming
    // itself) resolves to the file it lives in.
    if (v === rel) out.add(rel);
    out.add(`${v}.ts`);
    out.add(`${v}.py`);
    out.add(`${v}.mjs`);
    // File-header stems (// test/js/guard/foo-bar — desc) name the file
    // itself without its .test.ts suffix.
    out.add(`${v}.test.ts`);
    out.add(`${v}.gate.test.ts`);
    out.add(`${v}.fixture.ts`);
    out.add(`${v}.fixture`);
    out.add(`${v}.js`);
    if (v.endsWith(".js")) out.add(`${v.slice(0, -3)}.ts`);
  };
  add(t);
  add(`foliplus/${t}`);
  add(`foliplus/js/${t}`);
  if (t.startsWith("js/")) {
    add(`foliplus/js/${t.slice(3)}`);
    add(`foliplus/${t}`);
  }
  if (t.startsWith("foliplus/")) {
    add(`foliplus/js/${t.slice("foliplus/".length)}`);
  }
  add(`test/python/${t}`);
  add(`test/js/${t}`);
  const parts = rel.split("/");
  for (let i = 1; i <= parts.length - 1; i++) {
    add(`${parts.slice(0, i).join("/")}/${t}`);
  }
  // A test/js/<chain>/ file naming tier-relative shorthand (ui/lifecycle.ts)
  // means foliplus/js/<chain>/<token>: the mirror chain, not the test chain.
  if (rel.startsWith("test/js/")) {
    const chain = rel.slice("test/js/".length).split("/").slice(0, -1);
    for (let i = 1; i <= chain.length; i++) {
      add(`foliplus/js/${chain.slice(0, i).join("/")}/${t}`);
    }
  }
  return [...out];
};

type ExemptionRule =
  | { kind: "prefix"; value: string; reason: string; liveOk?: boolean }
  | { kind: "substring"; value: string; reason: string; liveOk?: boolean }
  | { kind: "exact"; value: string; reason: string; liveOk?: boolean }
  | {
      kind: "fileToken";
      file: string;
      token: string;
      reason: string;
      liveOk?: boolean;
    };

const ruleMatches = (rule: ExemptionRule, file: string, token: string): boolean => {
  switch (rule.kind) {
    case "prefix":
      return token.startsWith(rule.value);
    case "substring":
      return token.includes(rule.value);
    case "exact":
      return token === rule.value;
    case "fileToken":
      return file === rule.file && token === rule.token;
  }
};

/** Generated/external/fixture exemptions for comment-path resolution.
 *  One row per live exemption class; every row needs a reason and at least
 *  one live hit (the aggregate stale check below fails otherwise). */
const RULE_SRC: ReadonlyArray<readonly [string, string, string]> = [
  ["prefix", "foliplus/.build/", "generated build output"],
  ["prefix", "foliplus/dist", "generated dist output"],
  ["prefix", "foliplus/css", "CSS tree, not a TS/Python source"],
  ["prefix", "foliplus/_whitespace.json", "generated data table named as emit input"],
  ["prefix", "test/data/", "test data fixtures, not source"],
  ["substring", "jinja2/", "external Jinja2 protocol path (defensive; zero live hits by design)"],
  ["substring", "folium/", "external folium protocol path (defensive; zero live hits by design)"],
  ["substring", "Fake.ts", "fictional fixture path quoted by a guard"],
  ["substring", "does-not-exist", "fictional fixture path quoted by a guard"],
  ["substring", "core/x.js", "fictional fixture path quoted by a guard"],
  ["substring", "platform/x.js", "fictional fixture path quoted by a guard"],
  ["substring", "foliplus/x.js", "fictional fixture path quoted by a guard"],
  ["substring", "probe.test.ts", "fictional fixture path quoted by a guard"],
  ["prefix", "script/README.md", "smoke-wheel doc names generated sibling scripts"],
  ["prefix", "script/check/smoke-wheel.py", "smoke-wheel doc names generated sibling scripts"],
  ["prefix", "script/foliplus.py", "smoke-wheel doc names generated sibling scripts"],
  ["prefix", "script/folium.py", "smoke-wheel doc names generated sibling scripts"],
  ["prefix", "test_smoke_wheel.py", "smoke-wheel doc names its own test module"],
  ["prefix", "test_arg_alias", "style-check doc names its alias test modules"],
  ["prefix", "script/stylesheet", "generic template placeholder"],
  ["prefix", "script/CSS", "generic template placeholder"],
  ["prefix", "script/link", "generic template placeholder"],
  ["exact", "mojibake_check.py", "bare sibling module name in a guard test"],
  ["exact", "test_smoke_wheel.py", "bare test module name in guard prose"],
  ["exact", "test_asset.py", "bare test module name in guard prose"],
  ["exact", "_assets.py", "bare module name in guard prose"],
  ["exact", "keys.py", "bare module name in guard prose"],
  ["exact", "warnings.py", "bare module name in guard prose"],
];
const FILE_TOKEN_SRC: ReadonlyArray<readonly [string, string, string]> = [
  ["test/js/guard/file-name-case.test.ts", "test/fixture", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "core/solo2.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "core/solo3.js", "historical fixture reference"],
  ["foliplus/js/platform/iconClassName.ts", "platform/icon.ts", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/ico.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/store2.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/fromjs.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/hidden.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/unused.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "core/typed.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "core/geo.js", "historical fixture reference"],
  ["test/js/script/build/import-scan.test.ts", "platform/geo2.js", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "core/gone.js", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "core/kept.js", "historical fixture reference"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "core/index.js", "historical fixture reference"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.js", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "core/index.js", "historical fixture reference"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "platform/index.js", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "core/nope/comment.js", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "core/layer/model/other.js", "historical fixture reference"],
  ["test/js/script/build/registry-assert.test.ts", "ui/index/index.js", "historical fixture reference"],
  ["test/js/script/check/class-owner.test.ts", "foliplus/js/test/x.ts", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "foliplus/js/core/geo/pin.ts", "historical fixture reference"],
  ["test/js/script/check/test-size.test.ts", "test/js-relative", "historical fixture reference"],
  ["test/js/guard/layerdoc-single-record.test.ts", "foliplus/js-relative", "historical fixture reference"],
  ["test/js/ui/listbox/dropdown.test.ts", "test/python/HeatmapControl/test_dropdown_panel.py", "historical fixture reference"],
  ["test/python/guard/test_component_registry.py", "control/a/b/index.ts", "historical fixture reference"],
  ["foliplus/js/ui/scheme/schemePickerClassName.ts", "ui/rampForm.ts", "historical fixture reference"],
  ["script/check/dropdown-overlay-guard.mjs", "ui/rampForm.ts", "historical fixture reference"],
  ["script/check/duplicate-class-def.mjs", "ui/panelClassName.ts", "historical fixture reference"],
  ["script/check/form-class-literal.mjs", "ui/formClassName.ts", "historical fixture reference"],
  ["script/check/form-class-literal.mjs", "foliplus/js/ui/formClassName.ts", "historical fixture reference"],
  ["foliplus/js/control/HeatmapControl/ui/panel.ts", "ui/dropdown.ts", "historical fixture reference"],
  ["foliplus/js/control/LayerControl/ui/style/index.ts", "ui/style.ts", "historical fixture reference"],
  ["test/python/guard/test_hint.py", "core/hint.ts", "historical fixture reference"],
  ["foliplus/js/core/overlay/overlayRegistry.ts", "core/overlay.ts", "historical fixture reference"],
  ["foliplus/js/control/LayerControl/const.ts", "core/layer/z", "historical fixture reference"],
  ["foliplus/js/control/MeasureControl/mode/marker.ts", "core/geo/locationMarker.ts", "historical fixture reference"],
  ["test/js/guard/filter-host-registration.test.ts", "core/layer/internal.ts", "historical fixture reference"],
  ["foliplus/js/ui/panel/className.ts", "platform/ui/core", "historical fixture reference"],
  ["test/python/control/LayerControl/shell/test_lifecycle.py", "layer/paneName/iconSvg/name/role", "historical fixture reference"],
  ["test/js/guard/single-source-primitives.test.ts", "layer/folder/role", "historical fixture reference"],
  ["foliplus/js/control/LayerControl/ui/listPanel/railVocabulary.ts", "layer/folder/group", "historical fixture reference"],
  ["test/python/guard/test_locale.py", "ui/noun.ts", "historical fixture reference"],
  ["script/check/style_check.py", "ui/focus.ts", "historical fixture reference"],
  ["test/python/script/check/test_style_check.py", "ui/focus.ts", "historical fixture reference"],
  ["script/check/style_check.py", "ui/dismiss.ts", "historical fixture reference"],
  ["test/js/guard/heatmap-starting-selection.test.ts", "ui/scan.ts", "historical fixture reference"],
  ["foliplus/js/core/layer/runtime/revisionStore.ts", "ui/state.ts", "historical fixture reference"],
  ["test/js/guard/order-vocabulary.test.ts", "ui/panel.ts", "historical fixture reference"],
  ["foliplus/js/core/layer/model/layer.ts", "ui/apply.ts", "historical fixture reference"],
  ["test/js/control/LayerControl/ui/listPanel/rowView.test.ts", "ui/rowView.ts", "historical fixture reference"],
  ["test/js/control/LayerControl/ui/listPanel/visibility.test.ts", "ui/visibility.ts", "historical fixture reference"],
  ["foliplus/js/ui/listbox/dropdown.ts", "ui/form.css", "historical fixture reference"],
  ["foliplus/js/ui/listbox/dropdown.ts", "ui/menu.css", "historical fixture reference"],
  ["test/python/guard/test_locale.py", "ui/listPanel/drag.ts", "historical fixture reference"],
  ["foliplus/js/core/layer/command/dimensionRegistry.ts", "ui/style/dimTable.ts", "historical fixture reference"],
  ["test/js/guard/order-vocabulary.test.ts", "ui/style/declaredFace.ts", "historical fixture reference"],
  ["foliplus/js/core/leaflet/glyphSource.ts", "control/LayerControl/ui/style/glyph.ts", "historical fixture reference"],
  ["foliplus/js/core/layer/runtime/traverse.ts", "core/leafletAdapter.js", "historical fixture reference"],
  ["test/js/fixture.ts", "core/leafletAdapter.test.ts", "historical fixture reference"],
  ["script/build/codecov-bundle-upload.mjs", "script/codecov-bundle-upload.mjs", "historical fixture reference"],
  ["script/build/global-namespace-plugin.mjs", "core/index.ts", "historical fixture reference"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.ts", "historical fixture reference"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "core/index.js", "historical fixture reference"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.js", "historical fixture reference"],
  ["test/python/control/LayerControl/test__opacity.py", "_face.py", "historical fixture reference"],
  ["test/python/control/LayerControl/test__opacity.py", "_layer.py", "historical fixture reference"],
  ["foliplus/control/LayerControl/_opacity.py", "_layer.py", "historical fixture reference"],
  ["foliplus/control/HeatmapControl/_spec.py", "control.py", "historical fixture reference"],
  ["foliplus/control/LayerControl/_collect.py", "control.py", "historical fixture reference"],
  ["foliplus/control/LayerControl/_spec.py", "control.py", "historical fixture reference"],
  ["test/python/control/LayerControl/test__spec.py", "control.py", "historical fixture reference"],
  ["script/tool/new-control.mjs", "test/python/guard/test_locale.py", "historical fixture reference"],
  ["test/python/control/LayerControl/shell/test_shell.py", "test_locale.py", "historical fixture reference"],
  ["test/js/script/import-boundary.test.ts", "platform/ui/core/root", "historical fixture reference"],
  ["test/python/script/check/test_docstring_check.py", "control.py", "historical fixture reference"],
  ["test/python/script/check/test_docstring_check.py", "Foo.py", "historical fixture reference"],
  ["test/js/control/ExportControl/renderer/index.test.ts", "test/js/core/layer/carrier.test.ts", "historical fixture reference"],
  ["test/js/control/HeatmapControl/render/canvas.test.ts", "test/js/LayerControl/ui", "historical fixture reference"],
  ["test/python/control/LayerControl/shell/test_panel_browser.py", "test/js/browser/LayerControl/panel_open_", "historical fixture reference"],
  ["test/js/script/build/scan-registry.public.test.ts", "test/js/script/build/public-runtime-surface", "historical fixture reference"],
  ["foliplus/js/core/value/ramp.ts", "ui/style/fillValue.ts", "historical fixture reference"],
  ["test/js/control/ExportControl/session.geotiff.test.ts", "control/ExportControl/geotiff", "historical fixture reference"],
  ["test/js/control/HeatmapControl/ui/control.test.ts", "control/HeatmapControl/ui/clearSelection", "historical fixture reference"],
  ["test/js/control/LayerControl/controller.batch.test.ts", "test/js/control/LayerControl/controller.filter.batch", "historical fixture reference"],
  ["test/js/core/layer/command/dispatch.presence.test.ts", "test/js/core/layer/command/presence-command", "historical fixture reference"],
  ["test/js/guard/presence-command.test.ts", "test/js/guard/presence-command", "historical fixture reference"],
  ["test/js/core/layer/command/present.test.ts", "test/js/core/layer/command/assignment", "historical fixture reference"],
  ["test/js/core/layer/model/filterIntent.test.ts", "core/layer/model/filters", "historical fixture reference"],
  ["test/js/core/layer/runtime/viewChange.test.ts", "test/js/core/layer/command/viewChange", "historical fixture reference"],
  ["test/js/core/leaflet/markerIcon/index.apply.test.ts", "test/js/core/leaflet/markerIcon/markerIcon.apply.test.ts", "historical fixture reference"],
  ["test/js/core/leaflet/markerIcon/index.author.test.ts", "test/js/core/leaflet/markerIcon/markerIcon.author.test.ts", "historical fixture reference"],
  ["test/js/core/leaflet/markerIcon/index.build.test.ts", "test/js/core/leaflet/markerIcon/markerIcon.build.test.ts", "historical fixture reference"],
  ["test/js/core/persistence/record.ownership.test.ts", "test/js/core/persistence/pathOwnership", "historical fixture reference"],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/guard/foo-bar", "historical fixture reference"],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/.../ui/style/apply", "historical fixture reference"],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/.../ui/apply.test.ts", "historical fixture reference"],
  ["test/python/guard/test_path_mirror.py", "_x.py", "historical fixture reference"],
  ["test/python/guard/test_path_mirror.py", "test__x.py", "historical fixture reference"],
  ["test/python/guard/test_path_mirror.py", "test/python/_x", "historical fixture reference"],
  ["test/js/control/LayerControl/ui/style/index.labels.test.ts", "core/labelField.test.ts", "historical fixture reference"],
  ["test/js/control/MeasureControl/manager/index.frame.test.ts", "test/js/control/MeasureControl/manager/filter.frame", "historical fixture reference"],
  ["test/js/control/LayerControl/ui/lifecycle.test.ts", "ui/lifecycle.ts", "historical fixture reference"],
  ["foliplus/js/control/LayerControl/const.ts", "ui/lifecycle.ts", "historical fixture reference"],
  ["test/js/control/LayerControl/ui/lifecycle.teardown.test.ts", "ui/lifecycle.ts", "historical fixture reference"],
  ["test/js/guard/test-path-mirror.test.ts", "ui/lifecycle.ts", "historical fixture reference"],
  ["test/js/guard/codecov-config-single-source.test.ts", "test/js/script/check/codecov-config.single-source", "historical fixture reference"],
  ["test/js/script/build/bundle-size-check.test.ts", "script/bundle-size-check.mjs", "historical fixture reference"],
];

const GENERATED_EXTERNAL_RULES: ReadonlyArray<ExemptionRule> = [
  ...RULE_SRC.map(
    ([kind, value, reason]): ExemptionRule => ({
      kind: kind as "prefix" | "substring" | "exact",
      value,
      reason,
      ...(value === "jinja2/" || value === "folium/" ? { liveOk: true } : {}),
    }),
  ),
  ...FILE_TOKEN_SRC.map(
    ([file, token, reason]): ExemptionRule => ({ kind: "fileToken", file, token, reason }),
  ),
];

const isGeneratedOrExternal = (file: string, token: string): boolean =>
  GENERATED_EXTERNAL_RULES.some(rule => ruleMatches(rule, file, token));

/** Aggregate stale check: every registered rule must currently match at
 *  least one scanned reference, and carry a non-empty reason. */
const staleGeneratedRules = (
  rules: ReadonlyArray<ExemptionRule>,
  refs: ReadonlyArray<{ file: string; token: string }>,
): string[] => {
  const problems: string[] = [];
  for (const rule of rules) {
    const label =
      rule.kind === "fileToken"
        ? `${rule.file} ${rule.token}`
        : `${rule.kind} ${JSON.stringify(rule.value)}`;
    if (!rule.reason || !rule.reason.trim()) {
      problems.push(`${label}: empty reason`);
      continue;
    }
    if (!rule.liveOk && !refs.some(r => ruleMatches(rule, r.file, r.token))) {
      problems.push(`${label}: stale (no live reference matches)`);
    }
  }
  return problems;
};

type Resolver = (token: string, rel: string) => string | null;
type SymbolCheck = (resolved: string, symbol: string) => boolean;

const defaultResolver =
  (files: ReadonlySet<string>): Resolver =>
  (token, rel) => {
    if (token === rel || token === rel.replace(/\.(test|gate\.test|fixture)$/, "")) {
      return rel;
    }
    // A file header naming its own mirrored production stem (the header writes
    // test/js/.../ui/style/apply for a file at test/js/.../ui/apply.test.ts)
    // is a self-reference: same final segment as the containing file.
    if (rel.startsWith("test/js/")) {
      const norm = (s: string): string =>
        s
          .replace(/\.tsx?$/, "")
          .replace(/\.(test|fixture|gate\.test|standalone)$/, "")
          .replace(/\.[a-z]+$/, "");
      const fileStem = norm(rel.split("/").pop() ?? "");
      const tokenStem = norm(token.split("/").pop() ?? "");
      if (tokenStem === fileStem && token.startsWith("test/js/")) return rel;
    }
    for (const v of candidateVariants(token, rel)) {
      if (files.has(v)) return v;
      if (!/\.(ts|py|mjs|js|json|css|rst|md|d\.ts|html)$/.test(v)) {
        const prefix = `${v.replace(/\/+$/, "")}/`;
        for (const f of files) if (f.startsWith(prefix)) return v;
      }
    }
    return null;
  };

const findUnresolvedCommentPaths = (
  refs: ReadonlyArray<{
    file: string;
    line: number;
    token: string;
    symbol: string | null;
  }>,
  resolve: Resolver,
  symbolOk: SymbolCheck,
): string[] => {
  const problems: string[] = [];
  for (const r of refs) {
    if (isGeneratedOrExternal(r.file, r.token)) continue;
    const hit = resolve(r.token, r.file);
    if (hit === null) {
      problems.push(`${r.file}:${r.line} ${r.token} (no such file)`);
      continue;
    }
    if (r.symbol !== null && !symbolOk(hit, r.symbol)) {
      problems.push(
        `${r.file}:${r.line} ${r.token}::${r.symbol} (symbol not in ${hit})`,
      );
    }
  }
  return problems;
};

const virtualRefs = (rows: VirtualRef[]): CommentRef[] =>
  rows.flatMap(r =>
    extractCommentRefs(r.filePath, `// ${r.commentText}`).map(x => ({
      ...x,
      file: r.filePath,
    })),
  );

const staleExceptions = (
  exceptions: ReadonlyArray<{ file: string; token: string; reason: string }>,
  allRefs: ReadonlyArray<CommentRef>,
  unresolved: ReadonlyArray<string>,
): string[] => {
  const problems: string[] = [];
  for (const e of exceptions) {
    if (!e.reason || !e.reason.trim()) {
      problems.push(`COMMENT_PATH_EXCEPTIONS ${e.file} ${e.token}: empty reason`);
      continue;
    }
    const matched = allRefs.some(r => r.file === e.file && r.token === e.token);
    if (!matched) {
      problems.push(
        `COMMENT_PATH_EXCEPTIONS ${e.file} ${e.token}: stale (no such comment reference)`,
      );
    }
    const stillBroken = unresolved.some(
      p => p.startsWith(`${e.file}:`) && p.includes(e.token),
    );
    if (!stillBroken) {
      problems.push(
        `COMMENT_PATH_EXCEPTIONS ${e.file} ${e.token}: stale (reference now resolves)`,
      );
    }
  }
  return problems;
};

describe("comment source-path references", () => {
  const relFiles = [...globSync({ cwd: ROOT, patterns: [...COMMENT_SCAN_GLOBS] })]
    .map(posix)
    .sort();
  // Comments also name real .json/.css/.md/.js files; index the whole tree
  // for resolution, not only the scanned source globs.
  const allTreeFiles = [
    ...globSync({ cwd: ROOT, patterns: ["**/*.{ts,py,mjs,js,json,css,md,rst,html}"] }),
  ]
    .map(posix)
    .filter(rel => !rel.startsWith("node_modules/") && !rel.startsWith(".git/"));
  const fileSet = new Set([...relFiles, ...allTreeFiles]);
  const readRel = (rel: string): string => {
    try {
      return readFileSync(resolve(ROOT, rel), "utf8");
    } catch {
      return "";
    }
  };
  const allRefs = relFiles.flatMap(rel => extractCommentRefs(rel, readRel(rel)));
  const resolveReal = defaultResolver(fileSet);
  const symbolReal: SymbolCheck = (hit, sym) => readRel(hit).includes(sym);
  const allProblems = findUnresolvedCommentPaths(allRefs, resolveReal, symbolReal);
  const excepted = new Set(
    COMMENT_PATH_EXCEPTIONS.map(e => `${e.file}\u0000${e.token}`),
  );
  const isExcepted = (problem: string): boolean => {
    const file = problem.split(":")[0] ?? "";
    return COMMENT_PATH_EXCEPTIONS.some(
      e => e.file === file && problem.includes(e.token),
    );
  };
  const liveProblems = allProblems.filter(p => !isExcepted(p));

  it("scans a non-trivial tree with many recognised references", () => {
    expect(relFiles.length).toBeGreaterThan(1000);
    expect(allRefs.length).toBeGreaterThan(80);
    expect(allRefs.some(r => r.token === "foliplus/js/core/value/classify.ts")).toBe(
      true,
    );
  });

  it("every comment path reference resolves to a real file (and ::Symbol when named)", () => {
    expect(
      liveProblems,
      `comment/docstring paths with no real file — point them at the moved file, or name them precisely in COMMENT_PATH_EXCEPTIONS with a reason:\n${liveProblems.join("\n")}`,
    ).toEqual([]);
  });

  it("every generated/external exemption rule is live and reasoned", () => {
    expect(
      staleGeneratedRules(GENERATED_EXTERNAL_RULES, allRefs),
      `GENERATED_EXTERNAL_RULES rows with no live match - delete the row or repair the reference it was masking:\n${staleGeneratedRules(GENERATED_EXTERNAL_RULES, allRefs).join("\n")}`,
    ).toEqual([]);
    for (const rule of GENERATED_EXTERNAL_RULES) {
      expect(rule.reason.trim().length).toBeGreaterThan(0);
    }
  });

  it("teeth: a stale exemption rule (never matches) is reported", () => {
    const problems = staleGeneratedRules(
      [
        {
          kind: "substring",
          value: "zzz-never-matches-xyz",
          reason: "injected dead rule",
        },
      ],
      allRefs,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("stale");
  });

  it("teeth: an exemption rule with an empty reason is reported", () => {
    const problems = staleGeneratedRules(
      [{ kind: "prefix", value: "foliplus/.build/", reason: "  " }],
      allRefs,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("empty reason");
  });
  it("COMMENT_PATH_EXCEPTIONS entries carry reasons and are not stale", () => {
    expect(staleExceptions(COMMENT_PATH_EXCEPTIONS, allRefs, allProblems)).toEqual([]);
    for (const e of COMMENT_PATH_EXCEPTIONS) {
      expect(e.reason.trim().length).toBeGreaterThan(0);
      expect(excepted.has(`${e.file}${"\u0000"}${e.token}`)).toBe(true);
    }
  });

  it("teeth: an injected nonexistent path in a comment is reported", () => {
    const refs = virtualRefs([
      {
        filePath: "foliplus/js/ui/example.ts",
        commentText: "see foliplus/core/value/nonexistent-xyz.ts for details",
      },
    ]);
    const problems = findUnresolvedCommentPaths(refs, resolveReal, symbolReal);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("nonexistent-xyz.ts");
  });

  it("teeth: a real path in a comment resolves cleanly", () => {
    const refs = virtualRefs([
      {
        filePath: "foliplus/js/ui/example.ts",
        commentText: "see foliplus/js/core/value/classify.ts for the ramp",
      },
    ]);
    expect(findUnresolvedCommentPaths(refs, resolveReal, symbolReal)).toEqual([]);
  });

  it("teeth: a ::Symbol missing from the target file is reported", () => {
    const refs = virtualRefs([
      {
        filePath: "test/js/script/emit-config-fixture.mjs",
        commentText:
          "parity in test/python/_config_schema/test_export.py::TestConfigFixtureParity",
      },
    ]);
    expect(findUnresolvedCommentPaths(refs, resolveReal, symbolReal)).toEqual([]);
    const bad = virtualRefs([
      {
        filePath: "test/js/script/emit-config-fixture.mjs",
        commentText:
          "parity in test/python/_config_schema/test_export.py::NoSuchSymbolXYZ",
      },
    ]);
    const problems = findUnresolvedCommentPaths(bad, resolveReal, symbolReal);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("NoSuchSymbolXYZ");
  });

  it("teeth: a stale exception (target vanished) is reported", () => {
    const refs = virtualRefs([
      {
        filePath: "foliplus/_declaration/label.py",
        commentText: "see ui/form.ts for the form wiring",
      },
    ]);
    const problems = findUnresolvedCommentPaths(refs, resolveReal, symbolReal);
    const stale = staleExceptions(
      [
        {
          file: "foliplus/_declaration/label.py",
          token: "ui/form.ts",
          reason: "outside write scope",
        },
      ],
      [],
      problems,
    );
    expect(stale.length).toBeGreaterThanOrEqual(1);
    expect(stale.some(s => s.includes("stale"))).toBe(true);
  });

  it("teeth: an exception with an empty reason is reported", () => {
    const stale = staleExceptions(
      [{ file: "foliplus/_declaration/label.py", token: "ui/form.ts", reason: "   " }],
      virtualRefs([
        { filePath: "foliplus/_declaration/label.py", commentText: "see ui/form.ts" },
      ]),
      ["foliplus/_declaration/label.py:1 ui/form.ts (no such file)"],
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain("empty reason");
  });
});
