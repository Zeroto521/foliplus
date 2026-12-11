import { existsSync, readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

// Guards on the build toolchain: how the scripts expose themselves, how the
// `#script/*` alias is declared, how the lint config claims them, and that
// test/js/script/ mirrors script/ — one test file per real module, subdirectories
// included. None of these test a module in script/, so none of them live in
// test/js/script/: that directory stays a strict one-test-file-per-module
// mapping, and this file — named for what it guards, not for a module — owes
// no entry to the naming rule it enforces.
//
// Resolved against cwd, the same repo root every build script assumes.
const ROOT = resolve(".");

const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
// The rules moved to config/eslint/base.mjs; the root file is now a
// re-export. Reading the root file would parse zero `files: [...]` blocks and
// the scoping assertions below would go decorative — a thinner entry file
// would silently pass a guard that exists to catch glob typos.
const lintConfig = readFileSync(resolve(ROOT, "config/eslint/base.mjs"), "utf8");
const vitestConfig = readFileSync(resolve(ROOT, "vitest.config.mjs"), "utf8");
const testTsconfig = readFileSync(resolve(ROOT, "test/js/tsconfig.json"), "utf8");

const scriptModules = () =>
  globSync({
    cwd: ROOT,
    patterns: ["script/**/*.{js,cjs,mjs}"],
    ignore: ["node_modules/**", "script/sonda/**"],
  }).sort();

/** Every `files: [...]` list in the lint config, in document order. */
const fileGlobs = (): string[][] =>
  [...lintConfig.matchAll(/files:\s*\[([^\]]*)\]/g)].map(m =>
    [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]),
  );

const at = (n: number): string[] => {
  const lists = fileGlobs();
  expect(lists.length, `files: occurrence ${n + 1} not found`).toBeGreaterThan(n);
  return lists[n];
};

describe("script module surface", () => {
  it("uses one aggregate block, never an inline export", () => {
    for (const rel of scriptModules()) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      const decls = src.match(/^export\s+/gm) ?? [];

      expect(
        decls.length,
        `${rel}: split export surface — one aggregate block only`,
      ).toBeLessThanOrEqual(1);
      expect(
        src,
        `${rel}: inline export — use one export { … } block at the bottom`,
      ).not.toMatch(/^export\s+(?:const|let|var|function|class|default)\s/m);
    }
  });

  it("does not mix the two styles inside one module", () => {
    for (const rel of scriptModules()) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      const inline = /^export\s+(?:const|let|var|function|class)\s/m.test(src);
      const aggregate = /^export\s*\{/m.test(src);

      expect(
        inline && aggregate,
        `${rel}: mixes inline exports with an aggregate block`,
      ).toBe(false);
    }
  });
});

// The `#script/*` import alias is declared in three independent places.
// Dropping one of them breaks with a bare ERR_PACKAGE_IMPORT_NOT_DEFINED and no
// hint about which declaration drifted, so the trio is asserted together.
//
// The vitest half is not a hand-copied `resolve("script")` — it imports
// `testPathAliases` from script/build/build-path.mjs. This suite pins that wiring so
// a future drift fails here instead of at test import time.
describe("#script/* import alias", () => {
  it("package.json imports points #script/* at ./script/*", () => {
    expect(pkg.imports["#script/*"]).toBe("./script/*");
  });

  it("vitest resolve.alias maps #script via the build-path single source", () => {
    expect(vitestConfig).toMatch(/testPathAliases\s*\(/);
    expect(existsSync(resolve(ROOT, "script/build/build-path.mjs"))).toBe(true);
  });

  it("test/js tsconfig keeps the #script/* mapping live", () => {
    expect(testTsconfig).toMatch(/"#script\/\*"\s*:\s*\[\s*"\.\.\/\.\.\/script\/\*"/);
  });

  it("the mapped directory exists on disk", () => {
    expect(existsSync(resolve(ROOT, "script"))).toBe(true);
  });
});

// config/eslint/base.mjs is its own dead-config risk: a typo in one of its
// globs silently un-exempts half the tree, and nothing in the output mentions
// it.
describe("config/eslint/base.mjs rule scoping", () => {
  it("the module-surface block reaches both foliplus/js and script", () => {
    const blocks = fileGlobs();
    const last = at(blocks.length - 1);
    expect(last).toEqual(
      expect.arrayContaining(["foliplus/js/**/*.ts", "script/**/*.{js,cjs,mjs}"]),
    );
  });

  it("the base-quality block still claims every script extension", () => {
    const first = at(0);
    for (const ext of ["mjs", "cjs", "js"]) {
      expect(first, ext).toContain(`script/**/*.${ext}`);
    }
  });

  it("every script module is claimed by a linted extension", () => {
    const first = at(0);
    for (const rel of scriptModules()) {
      const match = /script\/.*\.(mjs|cjs|js)$/.exec(rel);
      expect(
        match && first.includes(`script/**/*.${match[1]}`),
        `${rel}: not claimed by the base-quality block`,
      ).toBe(true);
    }
  });

  it("component-isolation zones target the control/ namespace", () => {
    // Counter-proof for the directory move: after JS sources moved to
    // foliplus/js/control/<Name>/, the no-restricted-paths zone targets and
    // COMPONENT_GLOBS had to follow. A stale glob (still foliplus/js/<Name>/)
    // matches nothing and silently disables component isolation.
    expect(lintConfig).toContain("foliplus/js/control/${d}/**");
    expect(lintConfig).toContain("target: [`./foliplus/js/control/${dir}/**`]");
  });
  it("require() is exempted only for the test scripts", () => {
    // The exemption is a single scope containing nothing else: if it ever
    // absorbed script/ or foliplus/js, require() would be banned in the
    // build tooling or silently allowed in runtime code.
    const scopes = fileGlobs().map(scope => scope.join(","));
    expect(scopes).toContain("test/js/**/*.{js,ts}");
    const n = scopes.indexOf("test/js/**/*.{js,ts}");
    expect(at(n)).toEqual(["test/js/**/*.{js,ts}"]);
  });
});

// The lint config is the one file whose job is to check everything else, and it
// silently escaped every gate until this was written: a file outside the lint
// globs is a file no rule can reach, and nothing in the output says so.
describe("lint config is itself linted", () => {
  it("npm scripts cover every config file, in every gate", () => {
    // Symmetric on purpose: a per-script hand list is how `format:check` came to
    // cover config/ but not the root entry — the same half-covered shape the
    // rest of this block exists to catch.
    for (const script of ["lint", "format:check"] as const) {
      for (const file of ["config/**/*.mjs", "eslint.config.js"]) {
        expect(pkg.scripts[script], `${script} does not cover ${file}`).toContain(file);
      }
    }
  });

  it("every linted config file is claimed by a rule block", () => {
    // Without a `files:` block a file only inherits
    // `tseslint.configs.recommended` (23 rules); a block is what makes the
    // project's own rules apply (60+). The check runs over every config file
    // the lint script claims, so the next one added cannot fall back to the
    // recommended set unnoticed.
    const blocks = fileGlobs();
    const claimed = (file: string) => blocks.some(globs => globs.includes(file));
    for (const file of ["config/**/*.mjs", "eslint.config.js"]) {
      expect(claimed(file), `${file} is linted but no files: block claims it`).toBe(
        true,
      );
    }
  });
});

// The root entry must re-export the implementation, not redefine it. Without
// this, a future edit could put rules back in the root file and the guard
// above would keep passing against a stale implementation file.
describe("eslint root entry", () => {
  it("re-exports the implementation config", () => {
    const entry = readFileSync(resolve(ROOT, "eslint.config.js"), "utf8");
    expect(entry).toMatch(
      /export\s*\{\s*default\s*\}\s*from\s*"\.\/config\/eslint\/base\.mjs"/,
    );
  });

  it("holds no rule definitions of its own", () => {
    const entry = readFileSync(resolve(ROOT, "eslint.config.js"), "utf8");
    expect(entry).not.toMatch(/files:\s*\[/);
  });
});

// A test file's "subject stem" is its path relative to test/js/script/, minus
// the .test.ts extension: test/js/script/build/build.test.ts has stem
// "build/build", test/js/script/args.test.ts has stem "args". The module side
// uses the same convention under script/: the stem of script/build/build.mjs
// is also "build/build". The two must match segment-for-segment — a test under
// tool/ claiming a module under build/ (or vice versa) is a broken mirror, not
// a renamed file.
//
// Two stems have no module to code against: Makefile.test.ts and
// vitest.config.test.ts point at repo-root files that are not in script/. One
// entry per exception, each naming what the file really tests.
const NON_MODULE_TEST_SUBJECTS: Record<string, string> = {
  Makefile: "the root Makefile",
  "vitest.config": "vitest.config.mjs",
  "filter-store-single-source":
    "the generic-filter single-source + storage-boundary guard over foliplus/js production (controller must not reintroduce a layerFilters mirror; filter persistence only through the shared store), a tree guard not a script module",
  "import-boundary":
    "the JS layer import-boundary rules (foliplus/js), a tree guard not a script module",
};

// `test/js/script/<stem>.test.ts` has a subject when a module exists at the
// exact mirrored path `script/<stem>.{js,cjs,mjs}`, or a co-located module at
// `test/js/script/<stem>.{js,cjs,mjs}` (fixture-generation utilities), or
// `<stem>` is on the exception list above. Anything else is a fossil: a test
// file named for something that does not exist.
//
// A split test file adds one lowercase aspect word to the module stem
// (`check/patch-coverage.cli`): it has a subject when the module stem does AND
// the canonical `<module>.test.ts` still exists, so an aspect can never be the
// only test of a module and an aspect with no module is still a fossil.
const splitAspect = (stem: string): [string, string | null] => {
  if (stem in NON_MODULE_TEST_SUBJECTS) return [stem, null];
  const dot = stem.lastIndexOf(".");
  if (dot < 0) return [stem, null];
  const aspect = stem.slice(dot + 1);
  return /^[a-z]+$/.test(aspect) ? [stem.slice(0, dot), aspect] : [stem, null];
};

const hasModule = (stem: string) =>
  ["mjs", "cjs", "js"].some(
    ext =>
      globSync({
        cwd: ROOT,
        patterns: [`script/${stem}.${ext}`],
      }).length > 0 ||
      globSync({
        cwd: ROOT,
        patterns: [`test/js/script/${stem}.${ext}`],
      }).length > 0,
  ) || stem in NON_MODULE_TEST_SUBJECTS;

const hasSubject = (stem: string) => {
  const [module, aspect] = splitAspect(stem);
  if (!hasModule(module)) return false;
  if (aspect === null) return true;
  return (
    globSync({
      cwd: ROOT,
      patterns: [`test/js/script/${module}.test.ts`],
    }).length > 0
  );
};

describe("test/js/script naming", () => {
  it("every test file names the module it tests", () => {
    const tests = globSync({
      cwd: ROOT,
      patterns: ["test/js/script/**/*.test.ts"],
    }).sort();
    expect(tests.length).toBeGreaterThan(0);

    const stemOf = (rel: string) =>
      rel.replace(/^test\/js\/script\//, "").replace(/\.test\.ts$/, "");

    const exceptions = Object.entries(NON_MODULE_TEST_SUBJECTS)
      .map(([k, v]) => `  ${k} — ${v}`)
      .join("\n");

    for (const rel of tests) {
      const stem = stemOf(rel);
      expect(
        hasSubject(stem),
        `${rel}: tests no script/${stem}.{mjs,cjs,js} — rename it after the module, or add an entry saying what it tests.\nKnown exceptions:\n${exceptions}`,
      ).toBe(true);
    }

    // The other way: an entry that names no test file is a stale exception.
    for (const stem of Object.keys(NON_MODULE_TEST_SUBJECTS)) {
      expect(
        tests.some(rel => stemOf(rel) === stem),
        `NON_MODULE_TEST_SUBJECTS.${stem} matches no test/js/script/${stem}.test.ts`,
      ).toBe(true);
    }
  });

  it("still rejects a name that maps to nothing", () => {
    // Counter-proof. Without it the loop above would keep passing after someone
    // relaxed hasSubject into a prefix match or a wildcard exception — the guard
    // would go decorative and no test would notice. The fossil names are real:
    // namespace-plugin.test.ts tested a script that never existed; exports.test.ts
    // was the same pattern, testing package.json and eslint.config.js rather than
    // any script/exports.mjs; script-module-surface.test.ts sat in test/js/script/
    // named for a convention across script/ instead of a module inside it.
    expect(hasSubject("namespace-plugin")).toBe(false);
    expect(hasSubject("exports")).toBe(false);
    expect(hasSubject("script-module-surface")).toBe(false);
    expect(hasSubject("never-a-module")).toBe(false);
    expect(hasSubject("global-namespace-plugin")).toBe(false);
    expect(hasSubject("build/global-namespace-plugin")).toBe(true);
    expect(hasSubject("Makefile")).toBe(true);
    // An aspect split resolves through its module, and a dotted stem whose
    // module does not exist is still a fossil.
    expect(hasSubject("check/patch-coverage")).toBe(true);
    expect(hasSubject("check/patch-coverage.cli")).toBe(true);
    expect(hasSubject("check/never-a-module.cli")).toBe(false);
  });

  it("rejects a test mirrored into the wrong script subdirectory", () => {
    // The mirror rule is per-directory, not per-basename: a build/ test moved
    // under tool/ still names an existing module by basename, but its path stem
    // ("tool/build") no longer resolves to script/tool/build.mjs. Regressions
    // here mean the subdirectory symmetry of the mirror is being erased.
    expect(hasSubject("tool/build")).toBe(false);
    expect(hasSubject("build/build")).toBe(true);
  });
});

// The naming rule above runs one way: every test file must name a real module.
// The other direction — every module must have a test file — was the blind
// spot that left script/build/glyph.mjs uncovered. A module without a test can never
// be an accident: it is either tested, or named here with the reason it
// cannot be. The list is empty today; keeping it is what makes the gap below
// deliberate instead of silent.
const INTENTIONAL_NO_TEST: Record<string, string> = {};

// Same path-stem convention as the naming rule: script/build/build.mjs -> "build/build".
const scriptStem = (rel: string) =>
  rel.replace(/^script\//, "").replace(/\.(mjs|cjs|js)$/, "");

const scriptTestStems = (): Set<string> =>
  new Set(
    globSync({ cwd: ROOT, patterns: ["test/js/script/**/*.test.ts"] })
      .sort()
      .map(rel => rel.replace(/^test\/js\/script\//, "").replace(/\.test\.ts$/, "")),
  );

const isCovered = (stem: string) =>
  scriptTestStems().has(stem) || stem in INTENTIONAL_NO_TEST;

describe("script module coverage", () => {
  it("every script module is tested, or named as deliberately untested", () => {
    const intentional = Object.entries(INTENTIONAL_NO_TEST)
      .map(([k, v]) => `  ${k} — ${v}`)
      .join("\n");

    for (const rel of scriptModules()) {
      const stem = scriptStem(rel);
      expect(
        isCovered(stem),
        `${rel}: no test/js/script/${stem}.test.ts — add one, or name it as deliberately untested with the reason.\nKnown intentional gaps:\n${intentional}`,
      ).toBe(true);
    }
  });

  it("the escape hatch is neither stale nor decorative", () => {
    // An entry that no longer applies is dead config: it trains a reader to
    // trust the list, so a later real gap gets the same treatment for free.
    for (const stem of Object.keys(INTENTIONAL_NO_TEST)) {
      expect(
        scriptModules().some(rel => scriptStem(rel) === stem),
        `INTENTIONAL_NO_TEST.${stem} matches no script module`,
      ).toBe(true);
      expect(
        scriptTestStems().has(stem),
        `INTENTIONAL_NO_TEST.${stem} has a test file — drop the entry`,
      ).toBe(false);
    }

    // Counter-proof. Without it the loop above would keep passing after the
    // escape hatch stopped being a list and started matching everything — the
    // guard would go decorative and no test would notice.
    expect(isCovered("build/glyph")).toBe(true);
    expect(isCovered("build/compress")).toBe(true);
    expect(isCovered("compress")).toBe(false);
    expect(isCovered("tool/build")).toBe(false);
    expect(isCovered("never-a-module")).toBe(false);
  });
});

describe("event-name guard wiring", () => {
  it("npm run lint chains the event-name guard inline", () => {
    const lint = pkg.scripts.lint;
    expect(lint).toContain("node script/check/event-name.mjs");
    // eslint must still follow the guard in the same chain.
    expect(lint.indexOf("eslint")).toBeGreaterThan(lint.indexOf("event-name"));
  });

  it("no standalone guard:event-name npm script exists", () => {
    expect(pkg.scripts["guard:event-name"]).toBeUndefined();
  });

  it("removing the inline guard from the lint chain must fail the assertion", () => {
    const lint = pkg.scripts.lint;
    const without = lint.replace(/node script\/check\/event-name\.mjs(?: && )?/g, "");
    expect(without).not.toContain("event-name");
    // The original chain must contain it.
    expect(lint).toContain("event-name");
  });
});

describe("merge-fidelity guard wiring", () => {
  it("npm run lint chains the merge-fidelity guard inline", () => {
    const lint = pkg.scripts.lint;
    expect(lint).toContain("node script/check/merge-fidelity.mjs");
    // eslint must still follow the guard in the same chain.
    expect(lint.indexOf("eslint")).toBeGreaterThan(lint.indexOf("merge-fidelity"));
  });

  it("no standalone guard:merge-fidelity npm script exists", () => {
    expect(pkg.scripts["guard:merge-fidelity"]).toBeUndefined();
  });

  it("removing the inline guard from the lint chain must fail the assertion", () => {
    const lint = pkg.scripts.lint;
    const without = lint.replace(
      /node script\/check\/merge-fidelity\.mjs(?: --allowlist=[^ &]+)?(?: && )?/g,
      "",
    );
    expect(without).not.toContain("merge-fidelity");
    expect(lint).toContain("merge-fidelity");
  });
});

describe("style-mode-usage guard wiring", () => {
  it("npm run lint chains the style-mode guard inline", () => {
    const lint = pkg.scripts.lint;
    expect(lint).toContain("node script/check/style-mode-usage.mjs --check");
    expect(lint).toContain(
      "node script/check/style-mode-usage.mjs --check-legacy-alias",
    );
    // eslint must still follow the guards in the same chain.
    expect(lint.indexOf("eslint")).toBeGreaterThan(lint.indexOf("style-mode-usage"));
  });

  it("no standalone guard:style-mode npm script exists", () => {
    expect(pkg.scripts["guard:style-mode"]).toBeUndefined();
  });

  it("removing the inline guards from the lint chain must fail the assertion", () => {
    const lint = pkg.scripts.lint;
    const without = lint.replace(
      /node script\/check\/style-mode-usage\.mjs --check(?: && )?/g,
      "",
    );
    expect(without).not.toContain("style-mode-usage");
    // The original chain must contain them.
    expect(lint).toContain("style-mode-usage");
  });
});

// Every guard in test/js/guard/ is registered here with the invariant it
// guards. The directory is a category, not a mirror (see the layout block
// below), so a new guard file has no naming rule to satisfy — without this
// table it could land unannounced and nothing would say what it protects.
// Adding a guard means adding its entry in the same commit; the layout block
// fails on an unregistered file and on a stale entry.
const GUARD_TREE_SUBJECTS: Record<string, string> = {
  "asbuilt-claims":
    "the design's as-built claims are executable: retired symbols stay zero-hit in production code, one row per claim with a teeth sample and no allowlist",
  "geocode-no-dynamic-code":
    "the geocode extension surface executes no strings: eval/new Function/string timers are banned with one reviewed legacy exception and a stale check",
  "whitespace-table":
    "the host-union whitespace table has one JSON source; the generated JS table and both readers stay in step with it",
  "content-change-subscription":
    "the content funnel has one terminal event, one narrow View-reading subscriber, and no count -> content edge",
  "filter-write-frame":
    "panel filter writes are coalesced per source per frame; public setFilter and teardown flush, dispose drops",
  "filter-predicate-cache":
    "compiled filter predicates and the leaf-set memo key by filter content, never layer identity, with one invalidation funnel",
  "layer-kind-vocabulary":
    "tile/vector/canvas/solid/cluster/custom live in LAYER_KIND and LayerKind derives from it; no bare KIND token reaches core or tests",
  "filter-kind-vocabulary":
    "filter AST/dimension kinds come from FILTER_KIND; no raw enum/range/atom literal reaches a consumer",
  "filter-op-vocabulary":
    "filter atom ops come from FILTER_OP; its union type and runtime validator derive from the one table",
  "dimension-registry":
    "dimensions and their intent keys live in one core DIMENSION_REGISTRY; control-side LIVE/STYLE_KEYS/PARSE_OVERRIDE derive from it",
  "provider-kind-vocab":
    "built-in geocode provider kinds come from PROVIDER_KIND; registry keys, factory kinds and identity keys never spell a raw literal",
  "command-type-vocabulary":
    "command types come from the dispatcher vocabulary; controller and command modules never spell a raw type literal",
  "core-control-boundary":
    "the eight core/control concerns have one declared owner each; production scans keep core free of control imports and pin the recorded timer, overlay, bus and DOM sites",
  viewChangeHint:
    "LAYER_VIEW_CHANGED hints come from the one hint-kind table, and internal event names never reach public docs or snippets",
  "event-payload-contract":
    "the event dictionary, the typed payload map and the policy table name exactly the same events; an event added to one without the others is RED",
  "skip-todo-allowlist":
    "every skipped or todo test is a reviewed baseline entry; a new skip or a removed one must update the baseline",
  "presence-command":
    "registration, retirement and delete docs are built by core presence commands; the controller only sends runtime facts through one apply funnel",
  "option-row-a11y":
    "option role/tabindex/aria-selected paint has one owner; consumers never write the contract by hand",
  "heatmap-starting-selection":
    "Heatmap Reset never reopens the one-shot starting selection; the empty-source hint is decided in one module",
  "aggregate-funnel-writes":
    "visibility-input writes stay in the funnels that bump panelVersion; folds never invalidate aggregates",
  "panel-row-sequence":
    "panel DOM row order is a projection of the resolved View, never a second registry walk",
  "revision-funnel":
    "revision bumps only at declared content/visibility funnels; legacy sites are a burn-down admission list",
  "reveal-consumer":
    "the reveal UI intent borrows the shared scroll, highlight-class and duration primitives; uiIntent words are UI_INTENT members with one REVEAL write in public reveal()",
  "label-read-funnel":
    "the label merge and delegated provider-key translation live only in core/layer/resolve/dimension/label; no second table or hand-written label field list",
  "label-write-funnel":
    "every user label write goes through LayerAPI.setLabel and the core intent seam; only the controller write and the load-time seed touch the config manager",
  "fold-store-accessor":
    "fold opinions live on ListPanel; consumers read and write them only through its accessor methods, never the raw maps",
  "layerapi-contract":
    "the LayerAPI capability table is one frozen object referenced by both implementations; an advertised register bit stays false until its implementation lands",
  "layer-public-surface":
    "first-party controls import only the public LayerAPI surface from core/layer; internal named imports need a carded, non-stale admission",
  "layerdoc-single-record":
    "the aggregated LayerDoc record keeps one key, one timer and one debounce value; no production code reads a pre-aggregation key outside the one-shot cleanup",
  "hidden-filter-read-source":
    "the leaf hidden mask has one read facade; no direct hiddenIndex reads or compatibility set views elsewhere",
  "row-order-invariance":
    "DOM rows item-by-item equal View.rows per role; DOM is an id read face, not an order or ownership oracle",
  "dom-state-readback":
    "the domain layer reads no persisted UI intent back from the DOM; physical HIDDEN reads are allowlisted with reasons and stale entries fail",
  "face-dim-vocabulary":
    "every paint-face word is a dimension word or the one documented stroke/border alias; no silent face/dimension drift",
  "drag-row-source":
    "the drag path resolves row identity, ownership and order from the committed row frame; drag.ts reads no DOM attribute and scans no DOM rows",
  "resolve-once":
    "the order resolve facade is called once per apply; no second projection or control-side resolve call",
  "invariant-registry":
    "the section 8 invariant registry names one owner guard per invariant, declares only live probes, and derives the #5 priority-chain scan",
  "controller-size":
    "controller.ts raw lines only ratchet down; every I10a split batch lowers the pin and regrowth fails",
  "underscore-prefix":
    "own JS identifiers do not use a leading underscore reserved for Leaflet private APIs",
  "async-liveness":
    "async continuations must not outlive the component that mounted them",
  "author-name-single-write":
    "the captured layer author name has exactly one write site at registry creation",
  "declared-present-options":
    "presentDeclared takes named registryRole/base options; the core command run step is its only direct caller",
  "filter-doc-boundary":
    "filter intents live in OrderDoc.filters with one shape; no second mirror, raw namespace or revision write",
  "filter-condition-ownership":
    "condition slots have one writer and explicit ownership; no raw helper, owned:false or control-layer model access",
  "bare-timer":
    "delayed work goes through the timer owner, not a bare setTimeout/setInterval/rAF",
  "bare-dom-write-budget":
    "bare DOM writes stay at or below the reviewed per-file budget and carry a dom-exempt reason",
  "body-mount-guard":
    "statically recognizable direct/optional/parent-prop document.body mounts carry a body-mount-exempt reason; variable aliases remain review-only",
  "browser-snippet":
    "every browser probe is cited by a consumer and no two probes share a body",
  "config-contract-keys":
    "the CONFIG payload keeps one snake_case key spelling across Python and JS",
  "map-api-mount-registry":
    "every map.foliplus field mount is declared in the single owner registry and goes through its helpers",
  "config-default-fallback":
    "no JS-side \`??\` default on a required CONFIG field once a control is migrated",
  "config-default-parity":
    "live JS default constants stay equal to the generated Python schema fixture",
  "style-provenance-literal":
    "StyleProvenance is one STYLE_PROVENANCE vocabulary; only its two emit blocks are pinned, not the generic word none",
  "captier-literal":
    "capability tiers are one CAP_TIER vocabulary; capability slots name CapTier/NativeOrNoneTier/PaneOrNoneTier and never re-spell the union",
  "provenance-vocabulary":
    "provenance names and values use author/declared/intent; no retired user/declaration spelling in production modules",
  "config-entry-contract":
    "control entries bind only their own registered Config<Name>; no foreign/unknown config type or ComponentConfig leak in the control layer",
  "config-narrowing":
    "every control narrows CONFIG to its own generated Config<Name> schema",
  "data-attribute-contract":
    "data-* contract attribute names are spelled only at their single owner constant",
  "declared-key-sync":
    "the declared-key vocabulary is one set across Python key.py, JS declared/const.ts and the runtime accepted FOLIPLUS_KEYS set, and no bare declaration-key literal reaches a reader",
  "decision-records":
    "the section 9/10 decision rows keep a three-state status whose file pointers resolve, and a deferred card carries a scope",
  "deep-relative-path":
    "no test file reaches outside its own subtree with three or more ../ segments",
  "geometry-read-points":
    "listed layout-read functions keep a fixed number of geometry reads independent of row/label/chip count",
  "order-vocabulary":
    "the order-domain kind/key-prefix vocabulary is single-sourced in model/kind.ts + const.ts ROLE, not spelled as bare layer/folder/group/overlay/base literals",
  "rail-vocabulary":
    "rail row kinds, interaction/fold/occupant/event values, and data-foliplus-* attributes stay in railVocabulary.ts rather than drifting as bare literals",
  "rail-css-channel":
    "rail painting reads only vocabulary data attributes and the one sanctioned JS class; a bare :hover or panel selector cannot become a second state path",
  "rail-listener-scope":
    "rail pointer wakeups use the one delegated container listener; a row-bound listener becomes a second wake path",
  "derived-barrier":
    "derived-state projections run only through the invalidateDerived barrier",
  "derived-caches":
    "the six declared derived caches keep every write in its declared funnel and exactly one invalidation source; a terminal event channel keeps a consumer",
  "derived-field-write-points":
    "the LayerInfo filter/type mirrors are written only in their controller funnel functions",
  "export-decoupling": "ExportControl must not reference LayerControl internals",
  "control-note-vocabulary":
    "control docstrings, row section titles and value assertions stay pinned",
  "aria-contract-single-source":
    "ARIA state contracts have one writer; consumers cannot set their own",
  "effect-handler-table":
    "the apply side-effect handlers stay in one static, ordered table; apply.ts never calls a port directly or resolves twice",
  "finite-predicate-single-source":
    "the finite-number gate (typeof number && Number.isFinite) has one definition in core/value/finite; no second copy or local binding, every consumer imports it",
  "file-header":
    "the canonical file header stays on every registered module, every script/ tool and every control/ module",
  "crs-conversion-boundary":
    "toWgs84/fromWgs84 calls stay in registered CRS boundary modules; new boundaries need a reason",
  "crs-type-literal":
    "BD09 / GCJ02 / WGS84 is one CRS_TYPE vocabulary in core/geo/coord.ts, never a bare quoted literal elsewhere",
  "file-name-case":
    "TS module filenames stay lower-camelCase; test/fixture stems use the same case rule and legacy PascalCase files are burn-down only",
  "fold-arrow": "how far a row is opened is one state, not a per-arrow copy",
  "generated-id-vocabulary":
    "generated DOM id prefixes stay pinned to their class-name owners",
  "trigger-a11y":
    "the combobox-trigger ARIA identity attributes are spelled only in applyTriggerA11y; adapters route through it",
  "glyph-prefix-guard":
    "the panel glyph prefix is single-sourced while the author prefix stays free-form",
  "panel-rank-single-source":
    "every panel priority derives from the one rank table; no hand-filled rank or rank-dropping port",
  "overlay-registration":
    "injected overlay registrars reach the shared registry instead of being no-ops",
  "placement-read-write":
    "placement geometry is measured before any style write, and full DOM rebuilds are justified",
  "keyboard-ownership":
    "Arrow/Escape handling goes through the shared keyboard primitive",
  "layer-view-facade":
    "the public layer view derives from one facade resolve and is never re-resolved or re-sorted",
  "listener-guard":
    "raw listener registrations carry an adjacent // listener-exempt: comment",
  "layer-consumer-boundary":
    "first-party layer consumers read only public LayerAPI/event projections, never panel DOM, core internals, registry read-back or raw map walks",
  "marker-color-preset":
    "MARKER_COLOR_PRESET_HEX stays self-consistent in both directions",
  "marker-icon-set-icon-guard":
    "marker icon writes flow only through the whitelisted setLeafIcon call site",
  "mock-specifier": "every vi.mock/vi.doMock specifier resolves to a real file",
  "mode-blocking-declaration":
    "every registered component declares a mode role and the blocking matrix is derived, never hand-written",
  "nested-depth-clamp":
    "an over-deep order document is clamped to the render depth cap without dropping its leaves",
  "no-underscore-param":
    "named _x parameters never reappear in foliplus/js; bare positional _ and __ are legal",
  "query-api-facade":
    "the query read facade stays read-only and the controller keeps one applyCommand write funnel",
  "order-write-funnel":
    "order document writes stay in the apply funnel; direct doc/node mutation and registry reorder bypasses are rejected",
  "assignment-schema":
    "placement provenance is the closed declared/intent vocabulary with intent as the legacy default and invalid values repaired to intent",
  "placement-provenance":
    "placement provenance words come only from PLACEMENT_SOURCE; no bare legacy user/restored/declaration source in core/layer code",
  "prototype-assembly":
    "no Object.assign prototype build in foliplus/js outside the controlled defineControl assembly",
  "order-source":
    "the layer_doc order domain is the single source of panel order / map z / panel blocks; legacy order representations and registry reorder mutations are gone",
  "order-row-shape":
    "nested row facts stay declared and emitted by the real rail projection, not hand-copied into consumers",
  twinLiteralSync:
    "every cross-language twin literal is pinned from one subjects table with its extras",
  "selected-class-guard": "the selected-class spelling has one owner per widget",
  "select-write-single-source":
    "programmatic select writes and change dispatch go through one ui helper, never a hand-rolled copy in a control",
  "single-source-primitives":
    "the three #1407 single-source primitives keep exactly one definition and one copy of every driftable shape in foliplus/js",
  "slider-inset": "the slider half-thumb offset is one token, not a repeated calc",
  "row-frame-commit":
    "panel row creation, clearing and movement go through commitRowFrame; no second structural writer",
  "row-identity":
    "every row builder emits the shared .foliplus-row identity class, and role-header rows are first-class in it",
  "state-class-vocabulary":
    "bare state class tokens (is-on/loading/visible/open) are written only through their single-source owner",
  "storage-key-scope":
    "every persisted record key derives from the per-map storage scope",
  "ui-state-not-in-doc":
    "UI-local state stays out of both persisted records; fold opinions live only in the control-local record",
  "storage-key-vocabulary":
    "every storage-key suffix is a module-local STORAGE_SUFFIX constant, never an inline literal",
  "persisted-state-ownership":
    "every storage suffix has an owner and a state classification; an unclassified key or a stale row fails",
  "style-dimension-cycle":
    "the border and fill style dimensions do not form a module cycle",
  "task-number-drift":
    "internal task identifiers never leak into source, tests or comments",
  "teardown-step-name":
    "every semantic event derives one unique, greppable teardown step name",
  "test-path-mirror": "the test tree mirrors the production tree in both directions",
  "test-write-isolation":
    "tests write only under temp roots; no test injects a fixture into the live checkout",
  "v8-ignore": "v8-ignore comments stay on the lines they claim",
  vocabulary:
    "LayerRole is the single word for the overlay/base grouping, with no middle-layer vocabulary",
  "not-to-throw-ban":
    "not.toThrow alone is not a coverage claim: new occurrences are banned, exemptions need a reason and a real assertion, and the always-true resolves/rejects form is forbidden",
};

// Layout of the guard tree (single source of truth for "where does a guard live").
//
// `script/check/` holds the executable guards; `test/js/script/check/` mirrors
// them one-to-one (the naming rule this file already enforces). A guard that
// asserts a REPO-WIDE invariant over `foliplus/js/**` — vocabulary, listener
// registration, header drift, … — has no `script/check/<name>.mjs` twin, so it
// is not a mirror and must not sit in the mirror directory pretending to be
// one: it lives in `test/js/guard/`. Physical location then says what a test is,
// and the allow-list that used to excuse the misplaced ones shrinks away.
describe("guard-tree layout", () => {
  const GUARD_DIR = resolve(ROOT, "test/js/guard");
  const CHECK_DIR = resolve(ROOT, "test/js/script/check");

  const checkTests = () =>
    readdirSync(CHECK_DIR)
      .filter(n => n.endsWith(".test.ts"))
      .map(n => n.replace(/\.test\.ts$/, ""))
      .sort();

  it("every test in script/check/ mirrors a script/check/<name>.mjs", () => {
    const orphans = checkTests().filter(
      n => !existsSync(resolve(ROOT, "script/check", `${splitAspect(n)[0]}.mjs`)),
    );
    expect(
      orphans,
      `no script/check/<name>.mjs twin — move to test/js/guard/: ${orphans.join(", ")}`,
    ).toEqual([]);
  });

  it("keeps a test/js/guard/ directory for the repo-wide invariant guards", () => {
    expect(existsSync(GUARD_DIR), "test/js/guard/ must exist").toBe(true);
  });

  const guardTests = () =>
    readdirSync(GUARD_DIR)
      .filter(n => n.endsWith(".test.ts"))
      .map(n => n.replace(/\.test\.ts$/, ""))
      .sort();

  const isRegisteredGuard = (stem: string) => stem in GUARD_TREE_SUBJECTS;

  it("every test/js/guard/ test is registered with the invariant it guards", () => {
    const unregistered = guardTests().filter(stem => !isRegisteredGuard(stem));
    expect(
      unregistered,
      `add an entry to GUARD_TREE_SUBJECTS saying what it guards: ${unregistered.join(", ")}`,
    ).toEqual([]);
  });

  it("the guard registration list is neither stale nor decorative", () => {
    for (const stem of Object.keys(GUARD_TREE_SUBJECTS)) {
      expect(
        guardTests(),
        `GUARD_TREE_SUBJECTS.${stem} matches no test/js/guard/${stem}.test.ts`,
      ).toContain(stem);
      expect(
        GUARD_TREE_SUBJECTS[stem].trim().length,
        `GUARD_TREE_SUBJECTS.${stem} needs a description`,
      ).toBeGreaterThan(0);
    }

    // Counter-proof: the predicate must reject an unregistered stem, otherwise
    // the loop above would keep passing after it stopped checking anything.
    expect(isRegisteredGuard("vocabulary")).toBe(true);
    expect(isRegisteredGuard("never-a-guard")).toBe(false);
  });

  it("every test in test/js/guard/ has NO script/check/<name>.mjs twin", () => {
    const misplaced = readdirSync(GUARD_DIR)
      .filter(n => n.endsWith(".test.ts"))
      .map(n => n.replace(/\.test\.ts$/, ""))
      .filter(n => existsSync(resolve(ROOT, "script/check", `${n}.mjs`)));
    expect(
      misplaced,
      `has a script/check twin — belongs in script/check/: ${misplaced.join(", ")}`,
    ).toEqual([]);
  });
});
