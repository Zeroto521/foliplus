// script/build/esbuild-config — the real esbuild flags in one object, so tests cannot drift from the build
/**
 * The shared esbuild config for every artifact build.mjs emits.
 *
 * Factored out of build.mjs so a test can import the real thing instead of
 * hand-copying the same flags — a hand-copied copy silently disagrees the
 * first time the build changes (a target bump, a keepNames flip) without
 * the test ever noticing. `script/build/build.mjs` calls this once with the
 * resolved args; tests call it with the settings they want to inspect.
 *
 * Plugins are part of the config (postcss for CSS, sourceTransform for
 * inline SVG/HTML, globalNamespace for the shared-runtime bundle). A test
 * that only wants the minifier's behavior should read the scalar fields
 * (`minify`, `format`, `keepNames`, `sourcemap`, `allowOverwrite`) and
 * skip `plugins` — they are JS functions and don't serialize to CLI flags.
 *
 * Path aliases and `srcDir` come from `script/build/build-path.mjs` — the one
 * spelling shared with vitest and the build scripts. No esbuild `target`
 * is set (see that module); adding one would change emitted JS.
 */
import { pathAliases, resolveJsRoot } from "./build-path.mjs";
import { readTextOrNull } from "./read-input.mjs";
import { extractSchemaFingerprint } from "./schema-fingerprint.mjs";
import { createSourceTransformPlugin } from "./source-transform-plugin.mjs";
import { resolveVersion } from "./version.mjs";
import autoprefixer from "autoprefixer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import postcssNesting from "postcss-nesting";

/**
 * Build the esbuild config for a given mode. `dev` toggles minification and
 * identifier preservation (Python render-string tests rely on `keepNames`
 * finding `foliplus.showHint` etc. in unminified bundles). `root` is the
 * project root the source tree lives under.
 */
const esbuildCfgFor = ({ dev, root }) => {
  const srcDir = resolveJsRoot(root);
  const version = resolveVersion();

  // CSS sources are authored in nested syntax (CSS Nesting) and compiled to
  // flat selectors for maximum browser compatibility, then vendor-prefixed
  // via Autoprefixer (driven by the `browserslist` key in package.json).
  // `edition: '2021'` emits fully-flattened selectors (no `:is()` wrapper),
  // keeping specificity identical to hand-written flat CSS.
  const postcssProcessor = postcss([
    postcssNesting({ edition: "2021" }),
    autoprefixer(),
  ]);
  const postcssPlugin = {
    name: "postcss",
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async args => {
        const source = readFileSync(args.path, "utf-8");
        const result = await postcssProcessor.process(source, { from: args.path });
        return { contents: result.css, loader: "css" };
      });
    },
  };

  // Build-time schema fingerprint, embedded in config-schema.ts by
  // emit-config-schema.mjs. Byte-identical to the Python compute_schema_fingerprint()
  // the page header writes as window.foliplus.contractFingerprint, so the
  // runtime can report a page/bundle schema-generation mismatch. A missing or
  // malformed value is a build error: the committed config-schema.ts must be
  // regenerated with the dump (make config-schema-verify). JS-only builds never
  // spawn Python — the value is read from the generated TS with the same
  // extractor --verify uses.
  const schemaFingerprint = extractSchemaFingerprint(
    readTextOrNull(resolve(srcDir, "config-schema.ts")) ?? "",
  );
  if (schemaFingerprint === null) {
    throw new Error(
      `foliplus/js/config-schema.ts is missing or carries a malformed SCHEMA_FINGERPRINT — regenerate with: make config-schema-verify`,
    );
  }

  return {
    bundle: true,
    format: "iife",
    minify: !dev,
    // Sourcemaps are only useful when debugging the minified bundle in a
    // browser. foliplus bundles are embedded in Python-generated HTML and
    // shipped to end users, so production sourcemaps have no consumer.
    sourcemap: false,
    allowOverwrite: true,
    keepNames: dev,
    alias: pathAliases(root),
    // Same `git describe` value as the artifact banner, inlined for the
    // runtime console log (`[foliplus] foliplus@…`).
    //
    // __FOLIPLUS_SCHEMA__ is the schema fingerprint embedded in the generated
    // config-schema.ts (see emit-config-schema.mjs `buildConfigSchema`),
    // byte-identical to the Python compute_schema_fingerprint() the page writes as
    // `window.foliplus.contractFingerprint`. The runtime compares the two and
    // reports a page/bundle schema-generation mismatch. A missing value is a
    // build error: the committed config-schema.ts must be regenerated with the
    // dump (make config-schema-verify).
    define: {
      __FOLIPLUS_VERSION__: JSON.stringify(version),
      __FOLIPLUS_SCHEMA__: JSON.stringify(schemaFingerprint),
    },
    plugins: [postcssPlugin, createSourceTransformPlugin(srcDir)],
  };
};

export { esbuildCfgFor };
