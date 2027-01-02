#!/usr/bin/env node
// script/build/build — the one build entry, so dev and minified artifacts share the same pipeline and mode marker
/**
 * Build script — minify foliplus JS/CSS assets with esbuild.
 *
 * Pipeline:
 *   1. esbuild-bundle each component with SVG/HTML source transforms (via ``script/build/compress.mjs``)
 *   2. Merge the shared stylesheet modules -> ``dist/foliplus-common.min.css``
 *
 *   Source transforms run at bundle time via esbuild onLoad — no .build/ source
 *   mirror. Two scratch dirs remain: .build/js for the generated shared registry
 *   and .build/css for the merged stylesheet, which esbuild must read off disk.
 *
 * Usage:
 *   node script/build/build.mjs              # build all (minified)
 *   node script/build/build.mjs --dev        # unminified, keepNames (for PY identifier tests)
 *   node script/build/build.mjs --sonda      # build + generate one combined sonda report (HTML treemap)
 *   node script/build/build.mjs --verify     # don't build; assert the dist/ tree is complete
 */
import { parseArgs, runCli, usageText } from "../arg-parser.mjs";
import { childExitCode } from "./build-exit.mjs";
import { resolveJsRoot } from "./build-path.mjs";
import {
  assertNoSurvivorMarker,
  planDistMarker,
  settleDistMarker,
} from "./dist-marker.mjs";
import { verifyDist } from "./dist-verify.mjs";
import { esbuildCfgFor } from "./esbuild-config.mjs";
import { createGlobalNamespacePlugin } from "./global-namespace-plugin.mjs";
import { FAIL, OK } from "./glyph.mjs";
import { expandEntry, mergeCss } from "./merge-css.mjs";
import { registryProblems } from "./registry-assert.mjs";
import { computeSourceHash } from "./source-hash.mjs";
import { resolveVersion } from "./version.mjs";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { Config, processEsbuildMetafile } from "sonda";

// ── Config ──────────────────────────────────────────────────────
// Central path/flag config. `dev` toggles minification & identifier
// preservation — Python render-string tests rely on `keepNames` finding
// `foliplus.showHint` etc. in unminified bundles.
// The shared-runtime directory is bundled as foliplus-common.min.js and
// must NOT be externalized (it bundles the shared modules).
const SHARED_ENTRY = "runtime";

const BUILD_SPEC = {
  root: { type: "string", default: ".", desc: "Project root directory" },
  dev: { type: "bool", desc: "Unminified, keepNames" },
  verify: { type: "bool", desc: "Don't build; assert the existing dist/ is complete" },
  sonda: { type: "bool", desc: "Generate sonda bundle report (HTML treemap)" },
};
const main = async (argv = process.argv.slice(2)) => {
  const raw = parseArgs(argv, BUILD_SPEC);
  if (raw.help) {
    console.log(usageText(BUILD_SPEC));
    return 0;
  }
  if (raw.errors.length) {
    console.error(raw.errors.join("\n"));
    console.error(usageText(BUILD_SPEC));
    return 1;
  }
  const CFG = raw;
  CFG.root = resolve(CFG.root);

  const srcDir = resolveJsRoot(CFG.root);
  const controlDir = resolve(srcDir, "control");
  const cssDir = resolve(CFG.root, "foliplus/css");
  const controlCssDir = resolve(cssDir, "control");
  const distDir = resolve(CFG.root, "foliplus/dist");
  // Two scratch dirs, both gitignored: .build/js holds the generated shared
  // registry (scan-registry.mjs writes it, resolveSharedRegistryPlugin reads it
  // back), and .build/css holds the merged stylesheet, which must be a real
  // file for esbuild to compile it (see buildEntries).
  const buildJs = resolve(CFG.root, "foliplus/.build/js");
  const buildCss = resolve(CFG.root, "foliplus/.build/css");

  // ── Version banner ────────────────────────────────────────────────────────────
  // `git describe` (tag + distance + commit) — identical in local dev and CI,
  // resolved once and cached by script/build/version.mjs.
  const BUILD_VERSION = resolveVersion();

  /** esbuild onResolve plugin that redirects _shared-registry.js import
   *  (from runtime/index.ts) to the generated file in .build/js/. */
  const resolveSharedRegistryPlugin = {
    name: "resolve-shared-registry",
    setup(builder) {
      builder.onResolve({ filter: /_shared-registry\.js$/ }, () => ({
        path: resolve(buildJs, "_shared-registry.ts"),
      }));
    },
  };

  // ── Shared esbuild options ──────────────────────────────────────
  // Sourced from script/build/esbuild-config.mjs so tests import the real config
  // instead of re-typing the flags. See that module for what each field is.
  const esbuildCfg = esbuildCfgFor({ dev: CFG.dev, root: CFG.root });

  /** esbuild options for one artifact. Two things vary per artifact: tree
   *  shaking and the plugin list, both keyed on whether this is the shared
   *  entry. Component bundles read shared modules from the global namespace
   *  (so they tree-shake unused exports); the shared entry bundles them,
   *  which makes tree shaking meaningless and adds the registry plugin.
   *
   *  No runtime-presence banner: the Python layer already fail-fasts on a
   *  missing common bundle (`_build_shared_header` raises `MissingAssetsError`
   *  naming the file at render time), and `requireRuntime` inside the component
   *  IIFE covers the runtime check with the component's name. A banner outside
   *  the IIFE was a redundant third implementation that declared a top-level
   *  `const` — a second component bundle on the same page would then throw
   *  `Identifier already declared`. Only the version comment remains. */
  const artifact = (entryPoints, outfile, name) => {
    const shared = name === SHARED_ENTRY;
    // Identical for JS and CSS, but esbuild requires banner to be an object.
    const bannerText = `/*! foliplus@${BUILD_VERSION} · ${name} */\n`;
    const plugins = shared
      ? [...esbuildCfg.plugins, resolveSharedRegistryPlugin]
      : [...esbuildCfg.plugins, createGlobalNamespacePlugin(srcDir)];
    return {
      entryPoints,
      outfile,
      ...esbuildCfg,
      treeShaking: !shared,
      plugins,
      banner: {
        js: bannerText,
        css: bannerText,
      },
    };
  };

  /** Return the first path that exists, else null. */
  const resolveEntry = candidates => candidates.find(existsSync);

  /** Discover component entries (dirs with a matching `{Name}.{ts|js}`) under
   *  `foliplus/js/control/`, plus the shared runtime entry (`runtime/`) which
   *  lives outside `control/` and bundles as `foliplus-common.min.js`. */
  const findComponents = () => {
    const components = [];
    // Shared runtime first (bundles as foliplus-common.min.js).
    const runtimeJs = resolveEntry([
      resolve(srcDir, SHARED_ENTRY, "index.ts"),
      resolve(srcDir, SHARED_ENTRY, "index.js"),
    ]);
    if (runtimeJs) {
      components.push({ name: SHARED_ENTRY, js: runtimeJs, css: null });
    }
    const entries = readdirSync(controlDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      const jsFile = resolveEntry([
        resolve(controlDir, name, "index.ts"),
        resolve(controlDir, name, "index.js"),
      ]);
      // A component entry may live at `css/control/{Name}.css` (single file) or,
      // when the stylesheet is split across modules, at `css/control/{Name}/index.css`.
      const cssFile = resolveEntry([
        resolve(controlCssDir, name, "index.css"),
        resolve(controlCssDir, `${name}.css`),
      ]);
      if (jsFile) {
        components.push({ name, js: jsFile, css: cssFile });
      }
    }
    return components;
  };

  /** Shorthand for a path under dist/. */
  const out = name => resolve(distDir, name);

  /** One dist filename for a component name and extension. The same rule is
   *  implemented in Python (`_asset.control_assets`) and in the standalone
   *  release verifier (`smoke_wheel.artifact_name`); the three stacks cannot
   *  import each other, so the Python suites cross-check all three. */
  const artifactName = (name, ext) => `foliplus-${name}.min.${ext}`;

  /** Read every `*.css` module in a stylesheet directory as a sources map
   *  (filename → source text), sorted by filename for a deterministic merge. */
  const readCssDir = dir =>
    new Map(
      readdirSync(dir)
        .filter(f => f.endsWith(".css"))
        .sort()
        .map(f => [f, readFileSync(resolve(dir, f), "utf-8")]),
    );

  /** The shared stylesheet modules, concatenated in @import-declared
   *  dependency order.

  Every module in `css/common/` is picked up automatically — no maintained
  manifest. Order and drift guards live in `script/build/merge-css.mjs` (pure,
  unit-tested): a module that reads tokens declares `@import "token.css";`
  first, the build resolves the graph topologically, and an import that
  cannot resolve (or a cycle) fails the build loudly.
  */
  const mergeCommonCss = () => {
    const dir = resolve(cssDir, "common");
    if (!existsSync(dir)) return null;
    return mergeCss(readCssDir(dir), "common");
  };

  /** A component's split stylesheet (`css/control/{Name}/index.css`), concatenated in
   *  the entry's declared @import order — the cascade order, not a dependency
   *  graph. Falls back to null for a flat `css/control/{Name}.css` (no entry to expand),
   *  in which case the caller feeds the single file straight to esbuild. */
  const mergeComponentCss = name => {
    const dir = resolve(controlCssDir, name);
    const entryFile = resolve(dir, "index.css");
    if (!existsSync(entryFile)) return null;
    return expandEntry(readCssDir(dir), "index.css", name);
  };

  /** Build the full list of esbuild artifacts (components + merged common CSS).
   *  `withSonda` only enables metafile output per build — the metafiles are
   *  merged into a single sonda report after all builds complete. */
  const buildEntries = (components, withSonda) => {
    // `metafile: true` is what feeds the sonda treemap; it is per-artifact,
    // so set it once here rather than after every artifact() call.
    const enable = entry => (withSonda ? { ...entry, metafile: true } : entry);

    const artifacts = [];
    for (const { name, js, css } of components) {
      // The shared entry is exposed as "common" so the filename
      // foliplus-common.min.js pairs with the CSS.
      const outName = name === SHARED_ENTRY ? "common" : name;
      artifacts.push(enable(artifact([js], out(artifactName(outName, "js")), name)));
      // A split component stylesheet (`css/{Name}/index.css`) is merged below
      // from its modules; flat `css/{Name}.css` entries feed esbuild directly.
      if (css && !css.endsWith("index.css")) {
        // CSS carries no runtime deps — `banner.js` is a JS-only concern
        // (the shared-runtime assertion runs in the browser, not on stylesheets).
        artifacts.push(
          enable(artifact([css], out(artifactName(outName, "css")), name)),
        );
      }
    }

    // The merged common stylesheet still has to be a real file on disk.
    // esbuild's css loader runs the postcss onLoad (which flattens the nested
    // selectors) before minifying, and a merged stylesheet is a concatenation
    // of modules, so the nested rules have to survive that pass. Feeding the
    // merged source through a plugin's onLoad instead produced uncompiled
    // nesting straight into dist -- the .collapsed / .expanded rules silently
    // vanished.
    const merged = [
      // Shared stylesheet: dependency-ordered modules under css/common/.
      ["common.css", mergeCommonCss()],
      // Split component stylesheets: css/{Name}/index.css expanded in entry
      // order (cascade order).
      ...components
        .filter(({ css }) => css?.endsWith("index.css"))
        .map(({ name }) => [`${name}.css`, mergeComponentCss(name)]),
    ];
    for (const [file, body] of merged) {
      if (!body) continue;
      const tmpCss = resolve(buildCss, file);
      writeFileSync(tmpCss, body, "utf-8");
      const outName = file === "common.css" ? "common" : file.replace(/\.css$/, "");
      // CSS carries no runtime deps — see the earlier split-stylesheet call.
      artifacts.push(
        enable(artifact([tmpCss], out(`foliplus-${outName}.min.css`), outName)),
      );
    }
    return artifacts;
  };

  /** Record every component name that got artifacts emitted to dist/, plus what
   *  the build was made from.

  Values are bare names (`LayerControl`, `common`) — every artifact filename
  is `foliplus-<name>.min.<ext>`, so a reader builds both halves without
  knowing which entry is the shared runtime.

  Tested from both stacks: `test/python/script/build/test_asset.py` asserts wheel
  membership, `test/js/script/build/build.test.ts` asserts artifact presence.
  Deriving each from `findComponents` in prose gave three drifting copies;
  this is the one they read. Written only on a real build — `--verify` runs
  on a checkout that may not have `dist/` at all, and it must not touch it.

  `sourceHash` (script/build/source-hash.mjs) and `buildVersion` make
  `--verify` answer "was this dist built from these sources?", not just "does
  the tree exist?": a source edit without a rebuild now fails the gate instead of
  silently feeding the old bundle to the Python tests.
  */
  const writeArtifactManifest = filenames => {
    const names = filenames.map(name => (name === SHARED_ENTRY ? "common" : name));

    writeFileSync(
      resolve(distDir, "manifest.json"),
      `${JSON.stringify(
        {
          artifacts: names,
          sourceHash: computeSourceHash(CFG.root),
          buildVersion: BUILD_VERSION,
        },
        null,
        2,
      )}\n`,
    );
  };

  /** Merge per-build esbuild metafiles into one. Input/output paths are disjoint
   *  across builds (each build emits one artifact), so a shallow merge suffices. */
  const mergeMetafiles = metafiles => {
    const merged = { inputs: {}, outputs: {} };
    for (const mf of metafiles) {
      if (!mf) continue;
      Object.assign(merged.inputs, mf.inputs);
      Object.assign(merged.outputs, mf.outputs);
    }
    return merged;
  };

  /** Generate .build/js/_shared-registry.ts via external script.
   *  Auto-scans component imports for used exports (see scan-registry.mjs).
   *  Returns the child's exit code instead of exiting: the caller settles the
   *  dist marker first. A signal death has status null, which the exit-code
   *  mapping keeps non-zero (see build-exit.mjs). */
  const generateSharedRegistry = () => {
    const genResult = spawnSync(
      process.execPath,
      [
        resolve(import.meta.dirname, "scan-registry.mjs"),
        "--root",
        CFG.root,
        "--silent",
      ],
      { stdio: "pipe", encoding: "utf-8" },
    );
    if (genResult.error) throw genResult.error;
    if (genResult.stderr) console.error(genResult.stderr);
    if (genResult.status !== 0) {
      console.error(
        genResult.status === null
          ? `scan-registry.mjs was terminated by ${genResult.signal ?? "an unknown signal"}`
          : `scan-registry.mjs exited with code ${genResult.status}`,
      );
    }
    return childExitCode(genResult);
  };

  /** Assert the generated registry publishes what the components import.
   *
   * `scan-registry.mjs` exiting 0 only means it wrote a file: a partial or empty
   * registry (a scan that lost a spec, a generator regression, a truncated write)
   * leaves component shims resolving `window.foliplus.core.<x>` to undefined in
   * the browser. Compare the generated text against the same scan the generator
   * used, name every missing namespace/spec, and fail before esbuild — a broken
   * registry never becomes a bundle. Returns false instead of exiting so the
   * caller's dist-marker settle always runs. */
  const assertSharedRegistry = () => {
    const registryFile = resolve(buildJs, "_shared-registry.ts");
    let text;
    try {
      text = readFileSync(registryFile, "utf-8");
    } catch (e) {
      console.error(
        `Shared registry missing: ${registryFile} (${e.code ?? e.message}) — scan-registry.mjs did not write it`,
      );
      return false;
    }
    // The generator records the scan it used next to the registry; read that
    // rather than re-scanning (one scan; registry-assert.mjs owns the spec
    // mapping and already imports scan-registry.mjs).
    let usedExports;
    try {
      usedExports = JSON.parse(
        readFileSync(resolve(buildJs, "registry-used-exports.json"), "utf-8"),
      );
    } catch (e) {
      console.error(
        `Shared registry has no recorded scan (registry-used-exports.json: ${e.code ?? e.message}) — scan-registry.mjs did not write it`,
      );
      return false;
    }
    const problems = registryProblems(text, usedExports);
    if (problems.length) {
      console.error(
        "Shared registry is incomplete — components would read undefined globals:",
      );
      for (const problem of problems) console.error(`  ${problem}`);
      return false;
    }
    return true;
  };

  const run = async () => {
    if (CFG.verify) {
      const problems = verifyDist({ root: CFG.root, buildVersion: BUILD_VERSION });
      if (problems.length) {
        for (const problem of problems) console.error(problem);
        return 1;
      }
      console.log(`${OK} dist/ is complete and was built from this source tree`);
      return 0;
    }
    // Dist-mode marker lifecycle — plan/settle/assert are isolated in
    // dist-marker.mjs (see there for the full rationale); this entry only
    // threads CFG.dev + distDir into them.
    const devMarker = planDistMarker({ dev: CFG.dev, distDir });
    let failed = 0;
    let buildOk = false;
    try {
      console.time("build");
      // ── Step 1: Create output dirs (no source mirror needed)
      // SVG/HTML transforms run at esbuild bundle time via sourceTransformPlugin.
      mkdirSync(buildJs, { recursive: true });
      // CSS scratch is wiped before every build so a stale merged stylesheet from
      // a prior run can never be the one esbuild reads.
      rmSync(buildCss, { recursive: true, force: true });
      mkdirSync(buildCss, { recursive: true });

      // ── Step 2: Generate shared registry ───────────────────────────
      // Spawns scan-registry.mjs to write .build/js/_shared-registry.ts: the
      // shared exports the component bundles import, so the common bundle
      // publishes exactly those on window.foliplus and nothing wider.
      const registryCode = generateSharedRegistry();
      if (registryCode !== 0) return registryCode;
      if (!assertSharedRegistry()) return 1;

      // ── Step 3: Discover components & build entries ───────────────
      const components = findComponents();
      const sonda = CFG.sonda ? { Config, processEsbuildMetafile } : null;
      if (sonda) {
        console.log("  Sonda analysis enabled (combined report → bundle-treemap.html)");
      }
      const artifacts = buildEntries(components, CFG.sonda);
      console.log(
        `Building ${artifacts.length} artifacts for ${components.length} components...`,
      );

      // ── Step 4: esbuild bundle (parallel) ─────────────────────────
      const results = await Promise.allSettled(artifacts.map(opts => build(opts)));
      failed = results.filter(r => r.status === "rejected").length;
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.status === "fulfilled") {
          console.log(`  ${OK} ${basename(artifacts[i].outfile)}`);
        } else {
          console.error(
            `  ${FAIL} ${basename(artifacts[i].outfile)}: ${r.reason.message}`,
          );
        }
      }

      // ── Step 4.5: Combined sonda report (--sonda) ──
      // Merge per-build metafiles into one sonda treemap (bundle-treemap.html).
      if (sonda) {
        const metafiles = results
          .filter(r => r.status === "fulfilled")
          .map(r => r.value?.metafile)
          .filter(Boolean);
        const merged = mergeMetafiles(metafiles);
        // Side product for Codecov Bundle Analysis: the same merged metafile
        // sonda consumes, dumped so the upload adapter never re-runs esbuild.
        // Additive only — packaging behavior is unchanged.
        writeFileSync(
          resolve(CFG.root, "bundle-metafile.json"),
          `${JSON.stringify(merged, null, 2)}\n`,
        );
        const reportFile = resolve(CFG.root, "bundle-treemap.html");
        rmSync(reportFile, { force: true });
        const config = new sonda.Config(
          {
            format: "html",
            outputDir: CFG.root,
            filename: "bundle-treemap.html",
            open: false,
            include: [/\.(js|css)$/],
          },
          { integration: "esbuild" },
        );
        await sonda.processEsbuildMetafile(merged, config);
      }

      // A failed esbuild must not rewrite the manifest. Listing every component
      // with the current sourceHash while some artifacts are stale (or missing)
      // is exactly how the next `--verify` could accept old bundles. Leaving
      // the previous manifest untouched keeps `--verify` failing until a clean
      // build succeeds.
      buildOk = !failed;
      if (buildOk) writeArtifactManifest(components.map(c => c.name));
    } finally {
      settleDistMarker({ dev: CFG.dev, buildOk, marker: devMarker });
      assertNoSurvivorMarker({ dev: CFG.dev, marker: devMarker });
    }
    if (failed) return 1;
    console.timeEnd("build");
    return 0;
  };
  return run();
};

// CLI entry point: `node script/build/build.mjs [--dev|--verify|--sonda]`.
// Guarded so importing this module has no side effects.
runCli(main, import.meta.url);
