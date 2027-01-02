import { GUARD_TREE_SUBJECTS } from "./kit/guardTreeSubjects.js";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

// Guards on the build toolchain: how the scripts expose themselves, how the
// `#script/*` alias is declared, how the lint config claims them, that
// test/js/script/ mirrors script/ — one test file per real module, subdirectories
// included — that every third-party action is pinned to a single ref across all
// of `.github` (workflows plus nested composite actions), and that composite
// manifests only name contexts the runner supplies and keep `${{ … }}` out of
// their prose. None of these test a module in script/, so none of them live in
// test/js/script/: that directory stays a strict one-test-file-per-module
// mapping, and this file — named for what it guards, not for a module — owes no
// entry to the naming rule it enforces.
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

/** Entry scripts a caller launches directly — Makefile / package.json scripts /
 *  pre-commit hooks / workflow steps / test subprocess spawns — carry a
 *  shebang; pure library modules imported by other scripts do not. The sets
 *  are derived from the callers, never a hand list: a directly-launched file
 *  missing its shebang, or a library module that is never imported anywhere,
 *  fails here instead of drifting silently. Workflow steps and every test
 *  launch shape are included — a subprocess spawn, a `SCRIPT` constant handed
 *  to one, or the fixture helper that imports the entry in-process — so
 *  entries launched only from a test (persistence-bench, underscore-prefix-scan)
 *  and entries launched only from a workflow (pr_presence.py) are pinned too. */
const entryScripts = (): Set<string> => {
  const directCallers = ["Makefile", "package.json", ".pre-commit-config.yaml"]
    .map(rel => readFileSync(resolve(ROOT, rel), "utf8"))
    .join("\n");
  const workflowCallers = globSync({
    cwd: ROOT,
    patterns: [".github/workflows/*.{yml,yaml}"],
  })
    .sort()
    .map(rel => readFileSync(resolve(ROOT, rel), "utf8"))
    .join("\n");
  // Test files launch scripts as subprocesses (spawn/execFile with the path
  // as an argument); a plain import or mention there is not a launch.
  const testCallers = globSync({
    cwd: ROOT,
    patterns: ["test/js/script/**/*.{ts,tsx}"],
  })
    .sort()
    .map(rel => readFileSync(resolve(ROOT, rel), "utf8"))
    .join("\n");
  const found = new Set<string>();
  const addReal = (spec: string): void => {
    // Text mentions of paths that do not exist (test fixtures, examples)
    // are not launches; only real files can be missing a shebang.
    if (existsSync(resolve(ROOT, spec))) found.add(spec);
  };
  for (const m of directCallers.matchAll(/script\/[\w./-]+\.(?:mjs|py)/g)) {
    addReal(m[0]);
  }
  for (const m of workflowCallers.matchAll(/script\/[\w./-]+\.(?:mjs|py)/g)) {
    addReal(m[0]);
  }
  for (const m of testCallers.matchAll(
    /(?:spawn|spawnSync|execFile|execFileSync|runCli|runScript|runEntry|importScript)\s*\([\s\S]{0,200}?(?:#)?script\/[\w./-]+\.(?:mjs|py)/g,
  )) {
    const hit = m[0].match(/script\/[\w./-]+\.(?:mjs|py)/)?.[0];
    if (hit) addReal(hit);
  }
  // A test may bind the entry to a top-level constant and hand that to spawn:
  // `const SCRIPT = resolve(process.cwd(), "script", "build", "x.mjs")`.
  // Reading the literal path only inside the spawn call missed those, so the
  // constant is resolved back to its path when a launch names it.
  const scriptConsts = new Map<string, string>();
  for (const m of testCallers.matchAll(
    /const\s+([A-Za-z_$][\w$]*)\s*=\s*resolve\(\s*([\s\S]*?)\);/g,
  )) {
    const parts = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]);
    const at = parts.indexOf("script");
    if (at < 0) continue;
    const rel = parts.slice(at).join("/");
    if (/\.(?:mjs|py)$/.test(rel)) scriptConsts.set(m[1], rel);
  }
  for (const [name, rel] of scriptConsts) {
    const launched = new RegExp(
      `(?:spawn|spawnSync|execFile|execFileSync)\\s*\\([\\s\\S]{0,200}?\\b${name}\\b`,
    ).test(testCallers);
    if (launched) addReal(rel);
  }
  return found;
};

const importedStems = (): Set<string> => {
  const stems = new Set<string>();
  for (const rel of scriptModules()) {
    const src = readFileSync(resolve(ROOT, rel), "utf8");
    for (const m of src.matchAll(/from\s+"(?:\.\.\/|\.\/)([^"]+)"/g)) {
      stems.add(m[1].split("/").pop() ?? m[1]);
    }
    for (const m of src.matchAll(/from\s+"#script\/([^"]+)"/g)) {
      stems.add(m[1].split("/").pop() ?? m[1]);
    }
  }
  return stems;
};

describe("script entry shebangs", () => {
  it("every directly-launched script carries a shebang", () => {
    const entries = entryScripts();
    expect(entries.size, "the entry scan must not be empty").toBeGreaterThan(0);
    const missing: string[] = [];
    for (const rel of entries) {
      const first = readFileSync(resolve(ROOT, rel), "utf8").split("\n")[0] ?? "";
      if (!first.startsWith("#!/usr/bin/env ")) missing.push(rel);
    }
    expect(missing).toEqual([]);
  });

  it("a module with no shebang is imported by another script", () => {
    const stems = importedStems();
    expect(stems.size, "the import scan must not be empty").toBeGreaterThan(0);
    const orphans: string[] = [];
    for (const rel of scriptModules()) {
      const first = readFileSync(resolve(ROOT, rel), "utf8").split("\n")[0] ?? "";
      const stem = rel.split("/").pop() ?? rel;
      if (!first.startsWith("#!") && !stems.has(stem)) orphans.push(rel);
    }
    expect(orphans).toEqual([]);
  });

  it("derives entries launched only through a test helper or a SCRIPT constant", () => {
    // The derivation once read only a literal `script/…` inside a spawn call,
    // so a test that launches through the fixture helper
    // (`runCli("#script/check/…")`) or a top-level `SCRIPT` constant dropped
    // out of the entry set: the shebang check never saw those files, and only
    // the "imported by another script" assertion above kept them honest by
    // accident. Both shapes are real in this tree, so pin the two entries they
    // are the only launch path for.
    const entries = entryScripts();
    expect(entries).toContain("script/check/persistence-bench.mjs");
    expect(entries).toContain("script/check/underscore-prefix-scan.mjs");
  });
});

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
// "build/build", test/js/script/arg-parser.test.ts has stem "arg-parser". The module side
// uses the same convention under script/: the stem of script/build/build.mjs
// is also "build/build". The two must match segment-for-segment — a test under
// tool/ claiming a module under build/ (or vice versa) is a broken mirror, not
// a renamed file.
//
// Two stems have no module to code against: Makefile.test.ts and
// vitest.config.test.ts point at repo-root files that are not in script/. One
// entry per exception, each naming what the file really tests.
const NON_MODULE_TEST_SUBJECTS: Record<string, string> = {
  Makefile: "the root Makefile (Pascal proper name mirrors its subject)",
  "vitest.config": "vitest.config.mjs",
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

// ── third-party actions: one ref per action across all of `.github` ──
// Dependabot's `github-actions` ecosystem scans the repository root, so a
// composite under `.github/actions/<name>/` is invisible to it and its pinned
// versions fall behind the workflows that call it on their own. That drift is
// silent: the job still runs, just on two different releases of the same action.
// The fix is a single source of truth — every `uses:` of one action must name the
// same ref — so this scans the whole `.github` tree, not just workflows.
type ActionFile = { path: string; text: string };

/** One non-local `uses:` entry: the action name, its ref, and where it sits. */
type ActionUse = { name: string; ref: string; where: string };

/** YAML starts a comment at `#` only at line start or after whitespace, so a
 *  `#` inside a value (`a#b`) survives and a trailing note does not. */
const withoutComment = (line: string): string => {
  const hit = /(^|\s)#/.exec(line);
  return hit ? line.slice(0, hit.index) : line;
};

/** Every non-local `uses:` in one YAML text, in document order. Local
 *  (`./…`) actions carry no version and `docker://` refs are images, not
 *  actions — neither can drift, so neither is collected. A `# uses:` comment is
 *  not a pin and is stripped first. */
const collectThirdPartyUses = (path: string, text: string): ActionUse[] => {
  const found: ActionUse[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const hit = /^\s*(?:-\s*)?uses:\s*([^\s#]+)\s*$/.exec(withoutComment(line));
    if (!hit) return;
    const spec = hit[1];
    if (spec.startsWith("./") || spec.startsWith("docker://")) return;
    const at = spec.lastIndexOf("@");
    if (at < 1) return;
    found.push({
      name: spec.slice(0, at),
      ref: spec.slice(at + 1),
      where: `${path}:${index + 1}`,
    });
  });
  return found;
};

/** One problem per action whose ref is not the same in every file: the refs it
 *  was found under, each with its `file:line`. */
const versionDriftProblems = (files: ActionFile[]): string[] => {
  const byAction = new Map<string, ActionUse[]>();
  for (const { path, text } of files) {
    for (const use of collectThirdPartyUses(path, text)) {
      byAction.set(use.name, [...(byAction.get(use.name) ?? []), use]);
    }
  }
  const problems: string[] = [];
  for (const name of [...byAction.keys()].sort()) {
    const uses = byAction.get(name) ?? [];
    const refs = new Set(uses.map(use => use.ref));
    if (refs.size < 2) continue;
    const detail = uses
      .map(use => `${use.ref} at ${use.where}`)
      .sort()
      .join("; ");
    problems.push(`${name}: ${refs.size} refs — ${detail}`);
  }
  return problems;
};

const workflowYamls = (): string[] =>
  globSync({ cwd: ROOT, patterns: [".github/workflows/*.{yml,yaml}"] }).sort();

/** Recursive: the drift this guards lives in nested composites, not at the
 *  `.github/actions/` top level alone. */
const compositeYamls = (): string[] =>
  globSync({ cwd: ROOT, patterns: [".github/actions/**/action.{yml,yaml}"] }).sort();

const readActionFiles = (paths: string[]): ActionFile[] =>
  paths.map(path => ({ path, text: readFileSync(resolve(ROOT, path), "utf8") }));

describe("third-party action versions", () => {
  it("scans every workflow and every nested composite action", () => {
    // Floors, not equalities: measured 2026-12-27 — 3 workflows, 3 composite
    // actions (classify-diff, setup-deps, setup-playwright), 34 non-local
    // `uses:` entries. A glob that silently stopped matching would leave the
    // drift assertion below vacuously green.
    expect(workflowYamls().length).toBeGreaterThanOrEqual(2);
    expect(compositeYamls().length).toBeGreaterThanOrEqual(3);
    const uses = readActionFiles([...workflowYamls(), ...compositeYamls()]).flatMap(
      file => collectThirdPartyUses(file.path, file.text),
    );
    expect(uses.length).toBeGreaterThanOrEqual(30);
    // Both halves must contribute, or the scan covers only one of them.
    expect(uses.some(use => use.where.startsWith(".github/actions/"))).toBe(true);
    expect(uses.some(use => use.where.startsWith(".github/workflows/"))).toBe(true);
  });

  it("pins each third-party action to one ref everywhere it is used", () => {
    const problems = versionDriftProblems(
      readActionFiles([...workflowYamls(), ...compositeYamls()]),
    );
    expect(
      problems,
      `one action, one ref — bump every call site together:\n${problems.join("\n")}`,
    ).toEqual([]);
  });

  it("reports drift, accepts one ref, and ignores a commented-out ref", () => {
    const file = (path: string, ref: string): ActionFile => ({
      path,
      text: `steps:\n  - uses: actions/cache@${ref}\n`,
    });

    // RED: the same action under two refs is the failure this guard exists for.
    const drifted = versionDriftProblems([file("a.yaml", "v4"), file("b.yaml", "v6")]);
    expect(drifted).toHaveLength(1);
    expect(drifted[0]).toContain("actions/cache");
    expect(drifted[0]).toContain("v4 at a.yaml:2");
    expect(drifted[0]).toContain("v6 at b.yaml:2");

    // GREEN: the same ref everywhere is not drift.
    expect(versionDriftProblems([file("a.yaml", "v6"), file("b.yaml", "v6")])).toEqual(
      [],
    );

    // A comment is not a pin: a commented-out old ref must not count, and a
    // trailing note must not become part of the ref.
    const commented =
      "# uses: actions/cache@v1\nsteps:\n  - uses: actions/cache@v6 # was v4\n";
    expect(collectThirdPartyUses("c.yaml", commented)).toEqual([
      { name: "actions/cache", ref: "v6", where: "c.yaml:3" },
    ]);

    // Local actions and docker images carry no ref to compare.
    const local =
      "steps:\n  - uses: ./.github/actions/setup-deps\n  - uses: docker://alpine:3\n";
    expect(collectThirdPartyUses("d.yaml", local)).toEqual([]);
  });
});

// ── action metadata: composite manifests get a narrower context set ──
// A composite manifest is template-validated when the runner loads it, before a
// single step runs, and the contexts it accepts are only the ones the runner
// itself supplies. `job`, `needs`, `matrix`, `secrets`, `strategy` and `vars`
// belong to the workflow that CALLS the action, so naming one here fails the
// whole load: `Unrecognized named-value: 'job'`. A `uses:` scan cannot see this
// and neither can a YAML parse — both find the file perfectly well-formed.
//
// Two separate mistakes, so two checks:
//   1. a description is prose; an expression there is a mistake even when the
//      context happens to resolve, because the reader sees a substituted value
//      instead of the sentence the author wrote;
//   2. a workflow-only context anywhere in the manifest is a load error.
const metadataExpressionProblems = (path: string, text: string): string[] => {
  const problems: string[] = [];
  let blockIndent: number | null = null;
  let blockKey = "";
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === "") return;
    const where = `${path}:${index + 1}`;
    const indent = (line.match(/^\s*/) ?? [""])[0].length;

    if (blockIndent !== null) {
      // Still inside the block scalar: every deeper line belongs to its value.
      if (indent > blockIndent) {
        if (blockKey === "description" && line.includes("${{")) {
          problems.push(`${where}: ${blockKey} is not evaluated — ${line.trim()}`);
        }
        return;
      }
      blockIndent = null;
    }

    // `key: value` or `key: |` / `key: >` (optionally with a chomping marker).
    // A `- name: …` list item does not match: the dash is followed by a space,
    // not by `:`.
    const hit = /^(\s*)([A-Za-z_-]+):\s*([|>][-+]?)?\s*(.*)$/.exec(line);
    if (!hit) return;
    const [, , key, blockFlag, value] = hit;
    const watched = key === "description" || (key === "name" && indent === 0);
    if (blockFlag) {
      blockKey = key;
      blockIndent = indent;
      return;
    }
    if (watched && value.includes("${{")) {
      problems.push(`${where}: ${key} is not evaluated — ${value.trim()}`);
    }
  });
  return problems;
};

/** Contexts a composite manifest may NOT name. The runner supplies its own
 *  scope — `github`, `env`, `inputs`, `runner`, `steps` — and never the calling
 *  workflow's job graph, secrets or variables. `strategy` and `matrix` are both
 *  listed because matrix expansion happens in the workflow: a composite sees
 *  neither. */
const WORKFLOW_ONLY_CONTEXTS = [
  "job",
  "needs",
  "matrix",
  "strategy",
  "secrets",
  "vars",
] as const;

/** `file:line` for every `${{ … }}` in a composite manifest that names a
 *  workflow-only context. Inline `#` comments are stripped first so an example
 *  in prose is not reported, and every expression on the line is inspected. */
const workflowOnlyContextProblems = (path: string, text: string): string[] => {
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const body = withoutComment(line);
    for (const hit of body.matchAll(/\$\{\{([^}]*)\}\}/g)) {
      const named = WORKFLOW_ONLY_CONTEXTS.filter(context =>
        new RegExp(`(^|[^\\w.])${context}\\s*\\.`).test(hit[1]),
      );
      if (named.length > 0) {
        problems.push(
          `${path}:${index + 1}: ${named.join(", ")} unavailable in a composite — ${hit[0].trim()}`,
        );
      }
    }
  });
  return problems;
};

describe("action metadata expressions", () => {
  it("keeps `${{ … }}` out of fields the runner does not evaluate", () => {
    // Floor: 3 composite manifests today (measured 3). Both this scan and the
    // counter-proof below would go vacuous if the glob stopped matching.
    expect(compositeYamls().length).toBeGreaterThanOrEqual(3);
    const problems = readActionFiles(compositeYamls()).flatMap(file =>
      metadataExpressionProblems(file.path, file.text),
    );
    expect(
      problems,
      `the runner validates these fields but never evaluates them:\n${problems.join("\n")}`,
    ).toEqual([]);
  });

  it("catches a block-scalar description and a top-level name, and nothing else", () => {
    // RED: the real incident — an expression inside a multi-line description.
    expect(
      metadataExpressionProblems(
        "x.yaml",
        "description: >-\n  Callers pass `${{ job.name }}` here.\n",
      ),
    ).toHaveLength(1);
    // RED: a single-line top-level name.
    expect(
      metadataExpressionProblems("x.yaml", "name: Upload ${{ github.ref }}\n"),
    ).toHaveLength(1);

    // GREEN: the same shape in an evaluated field is the whole point of the
    // action, so it must not be reported.
    expect(
      metadataExpressionProblems(
        "x.yaml",
        "steps:\n  - uses: codecov/codecov-action@v7\n    with:\n      flags: ${{ inputs.flags }}\n",
      ),
    ).toEqual([]);
    // GREEN: prose with no expression, and a step's own `name:` (a list item).
    expect(
      metadataExpressionProblems(
        "x.yaml",
        "description: >-\n  Plain prose.\nsteps:\n  - name: Resolve version\n",
      ),
    ).toEqual([]);
  });

  it("never names a context only the calling workflow supplies", () => {
    // Floors: 3 composite manifests today (measured 3); the scan and the
    // counter-proof below both go vacuous if the glob stops matching.
    expect(compositeYamls().length).toBeGreaterThanOrEqual(3);
    const files = readActionFiles(compositeYamls());
    const problems = files.flatMap(file =>
      workflowOnlyContextProblems(file.path, file.text),
    );
    expect(
      problems,
      `pass the value in through an input instead:\n${problems.join("\n")}`,
    ).toEqual([]);

    // RED: the real incident — `job.name` inside a `flags` description. The
    // runner validates this text and has no `job` context to resolve it with.
    expect(
      workflowOnlyContextProblems(
        "x.yaml",
        "description: >-\n  Callers pass `${{ job.name }}` here.\n",
      ),
    ).toHaveLength(1);
    // RED: a secret read directly, and a matrix gate written inside the action.
    expect(
      workflowOnlyContextProblems(
        "x.yaml",
        "steps:\n  - uses: codecov/codecov-action@v7\n    with:\n      token: ${{ secrets.CODECOV_TOKEN }}\n",
      ),
    ).toHaveLength(1);
    expect(
      workflowOnlyContextProblems(
        "x.yaml",
        "steps:\n  - uses: codecov/codecov-action@v7\n    if: ${{ needs.classify.outputs.code == 'true' }}\n",
      ),
    ).toHaveLength(1);

    // GREEN: everything a composite is allowed to read, plus the plain prose
    // spelling the description was corrected to.
    expect(
      workflowOnlyContextProblems(
        "x.yaml",
        [
          "steps:",
          "  - uses: codecov/codecov-action@v7",
          "    with:",
          "      token: ${{ inputs.token }}",
          "      flags: ${{ inputs.flags }}",
          "      key: playwright-${{ runner.os }}-${{ steps.pwver.outputs.version }}",
          "    if: ${{ github.event_name == 'pull_request' }}",
          "description: >-",
          "  Callers pass the `job.name` they already hold.",
          "",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

// ── classify-diff: a PR is classified by its own diff ──
// The action decides whether the expensive jobs run. It used
// `git diff --name-only "$base" HEAD` (two-dot): once the base branch moved
// past the fork point, the base's later commits were attributed to the PR and
// a CHANGELOG-only PR ran the whole matrix. The shell below is read from the
// action itself (not copied) and run against throwaway git repositories, so
// the YAML and its behavior cannot drift apart.
const CLASSIFY_ACTION = readFileSync(
  resolve(ROOT, ".github/actions/classify-diff/action.yaml"),
  "utf8",
);

/** The action's inline bash, unindented from the YAML block scalar. */
const classifyScript = (): string => {
  const lines = CLASSIFY_ACTION.split(/\r?\n/);
  const start = lines.findIndex(line => /^\s*run:\s*\|/.test(line));
  expect(start, "classify-diff has no run: | block").toBeGreaterThan(-1);
  const indent = (lines[start + 1].match(/^\s*/) ?? [""])[0].length;
  expect(indent).toBeGreaterThan(0);
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() !== "" && (line.match(/^\s*/) ?? [""])[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
};

/** bash is on PATH on CI; a Windows dev box has Git's bash off PATH. */
const BASH = (() => {
  if (process.platform !== "win32") return "bash";
  return (
    ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files/Git/usr/bin/bash.exe"].find(
      path => existsSync(path),
    ) ?? null
  );
})();

const git = (dir: string, args: string[]): string => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
};

type ClassifyRepo = { dir: string; fork: string; advanced: string };

/** A repo shaped like the real case: `pr` forked at `fork`, `main` moved on to
 *  `advanced` afterwards, and `origin` (a bare sibling) has both. */
const withClassifyRepo = (
  changedFiles: Record<string, string>,
  fn: (repo: ClassifyRepo) => void,
): void => {
  const dir = mkdtempSync(join(tmpdir(), "classify-"));
  const origin = `${dir}-origin.git`;
  try {
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "test"]);
    writeFileSync(join(dir, "base.txt"), "base\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-qm", "base"]);
    const fork = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "-b", "pr"]);
    for (const [rel, content] of Object.entries(changedFiles)) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    git(dir, ["add", "."]);
    git(dir, ["commit", "-qm", "pr"]);
    git(dir, ["checkout", "-q", "main"]);
    writeFileSync(join(dir, "main-after-fork.ts"), "code\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-qm", "main moves"]);
    const advanced = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["checkout", "-q", "pr"]);
    git(dir, ["init", "--bare", "-q", origin]);
    git(dir, ["remote", "add", "origin", origin]);
    git(dir, ["push", "-q", "origin", "main", "pr"]);
    fn({ dir, fork, advanced });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(origin, { recursive: true, force: true });
  }
};

/** Run the action's shell with the GitHub expressions substituted. */
const classify = (dir: string, base: string, event = "pull_request"): string => {
  const output = join(
    tmpdir(),
    `classify-out-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`,
  );
  writeFileSync(output, "");
  try {
    const script = classifyScript()
      .replace(/\$\{\{\s*github\.event_name\s*\}\}/g, event)
      .replace(/\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}/g, base);
    const r = spawnSync(BASH as string, ["-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: output.replace(/\\/g, "/") },
    });
    expect(r.status, r.stderr).toBe(0);
    return readFileSync(output, "utf8").trim();
  } finally {
    rmSync(output, { force: true });
  }
};

describe.skipIf(!BASH)("classify-diff", () => {
  it("a docs-only PR behind an advanced base is docs-only", () => {
    // The real case: base.sha is main's tip (not the fork point), so a
    // two-dot diff also reports main's later commits.
    withClassifyRepo(
      { "CHANGELOG.md": "docs\n", "doc/source/x.md": "docs\n" },
      ({ dir, advanced }) => {
        expect(classify(dir, advanced)).toBe("code=false");
      },
    );
  });

  it("a docs-only PR at the fork point is docs-only", () => {
    withClassifyRepo({ "CHANGELOG.md": "docs\n" }, ({ dir, fork }) => {
      expect(classify(dir, fork)).toBe("code=false");
    });
  });

  it("a PR that also changes code is code", () => {
    withClassifyRepo(
      { "CHANGELOG.md": "docs\n", "pr.ts": "code\n" },
      ({ dir, advanced }) => {
        expect(classify(dir, advanced)).toBe("code=true");
      },
    );
  });

  it("a non-PR event is always code", () => {
    withClassifyRepo({ "CHANGELOG.md": "docs\n" }, ({ dir, advanced }) => {
      expect(classify(dir, advanced, "push")).toBe("code=true");
    });
  });

  it("an unreadable base is code (fail-safe)", () => {
    withClassifyRepo({ "CHANGELOG.md": "docs\n" }, ({ dir }) => {
      expect(classify(dir, "0".repeat(40))).toBe("code=true");
    });
  });

  it("fetches a base that is absent locally and still classifies by the merge base", () => {
    // The fork-PR checkout case: the clone has only the PR branch, so the base
    // commit lives on origin. The fetch succeeds (not the fail-safe path), and
    // the docs-only diff must still be classified from the merge base.
    withClassifyRepo({ "CHANGELOG.md": "docs\n" }, ({ dir, advanced }) => {
      const clone = mkdtempSync(join(tmpdir(), "classify-fetch-"));
      try {
        // --no-local forces the transport, so main's advanced commit is really
        // absent from the clone's object store rather than hardlinked in.
        git(clone, [
          "clone",
          "-q",
          "--no-local",
          "--single-branch",
          "--branch",
          "pr",
          `${dir}-origin.git`,
          ".",
        ]);
        const present = spawnSync("git", ["cat-file", "-e", `${advanced}^{commit}`], {
          cwd: clone,
          encoding: "utf8",
        });
        expect(
          present.status,
          "the advanced base must be absent before the fetch",
        ).not.toBe(0);
        expect(classify(clone, advanced)).toBe("code=false");
      } finally {
        rmSync(clone, { recursive: true, force: true });
      }
    });
  });
});
