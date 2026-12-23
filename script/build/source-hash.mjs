// script/build/source-hash — one content hash of the JS/CSS sources, so --verify can tell a rebuilt dist from a stale one
/**
 * Why a content hash: dist/manifest.json used to record only the artifact
 * NAMES, so `--verify` proved the tree existed, never that it was built from
 * the sources in front of it. A source edit without a rebuild therefore passed
 * the gate, and the Python tests rendered the previous bundle.
 *
 * Algorithm: walk foliplus/js, foliplus/css and the explicit BUILD_INPUTS
 * scripts (the scripts whose code feeds a bundle, a transform, the generated
 * registry or the manifest hash itself), plus the root config files that drive
 * the build (package.json browserslist/deps and tsconfig.json), skip build
 * outputs (.build, dist, node_modules) and sourcemaps, sort by POSIX relative
 * path, then sha256 over `path \0 content \0` in that order. The path is part
 * of the digest, so renaming a module changes the hash even when no content
 * byte does, and the sorted order makes the result independent of directory
 * enumeration order.
 *
 * GATE_SCRIPTS are checks/reporters around the build (bundle gates, codecov
 * upload, dist verification, schema emission, CLI glyphs). They never feed a
 * bundle, so editing one must NOT churn sourceHash and force a rebuild. The two
 * lists are mutually exclusive and jointly cover every script/build/*.mjs
 * (guarded by test/js/script/build/source-hash.gate.test.ts).
 *
 * Excludes dist/ because the manifest itself lives there (a hash that covered
 * its own output could never stabilize), and .build/ because those files are
 * regenerated on every build (the shared registry is generated from the sources
 * the hash already covers).
 *
 * Imports only fs/crypto on purpose: the gate and its tests must never load
 * esbuild just to read a hash.
 */
import { createHash } from "crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, resolve, sep } from "path";

/** Source trees and the explicit build scripts whose code defines a build. */
const BUILD_INPUTS = [
  "foliplus/js",
  "foliplus/css",
  "script/build/build-path.mjs",
  "script/build/build.mjs",
  "script/build/compress.mjs",
  "script/build/esbuild-config.mjs",
  "script/build/global-namespace-plugin.mjs",
  "script/build/import-scan.mjs",
  "script/build/merge-css.mjs",
  "script/build/prettierConfig.mjs",
  "script/build/read-input.mjs",
  "script/build/scan-registry.mjs",
  "script/build/schema-fingerprint.mjs",
  "script/build/source-hash.mjs",
  "script/build/source-transform-plugin.mjs",
  "script/build/version.mjs",
];

/** Checks and reporters around the build; excluded from sourceHash. */
const GATE_SCRIPTS = [
  "script/build/build-exit.mjs",
  "script/build/bundle-fuse.mjs",
  "script/build/bundle-size-check.mjs",
  "script/build/bundle-size-lib.mjs",
  "script/build/bundle-stale.mjs",
  "script/build/codecov-bundle-report.mjs",
  "script/build/codecov-bundle-upload.mjs",
  "script/build/dist-marker.mjs",
  "script/build/dist-verify.mjs",
  "script/build/emit-config-schema.mjs",
  "script/build/emit-component-registry.mjs",
  "script/build/emit-whitespace.mjs",
  "script/build/glyph.mjs",
  "script/build/registry-assert.mjs",
];

/** Root config files read by the build (browserslist/deps, TS settings).
 *  Hand-maintained by design: unlike BUILD_INPUTS there is no single directory
 *  for root configs. When you teach a build script to read a new root config,
 *  add it here in the SAME commit — test/js/script/build/source-hash.test.ts
 *  scans script/build for root config references and fails if one is missing. */
const CONFIG_FILES = ["package.json", "tsconfig.json"];

/** Directories that are build outputs, never inputs. */
const EXCLUDED_DIRS = new Set([".build", "dist", "node_modules"]);

/** Sourcemaps are build side products, not source. */
const EXCLUDED_FILE = /\.map$/;

/** Every source file under `root`, as repo-relative POSIX paths, sorted.
 *  Directory prefixes are walked; explicit script prefixes are single files. */
const sourceFiles = root => {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, rel);
      else if (!EXCLUDED_FILE.test(entry.name)) files.push(rel);
    }
  };
  for (const prefix of BUILD_INPUTS) {
    const target = resolve(root, prefix);
    if (!existsSync(target)) continue;
    if (statSync(target).isDirectory()) walk(target, prefix);
    else if (!EXCLUDED_FILE.test(prefix)) files.push(prefix);
  }
  for (const name of CONFIG_FILES) {
    if (existsSync(resolve(root, name))) files.push(name);
  }
  return files.sort();
};

/** The content hash of a source tree, lowercase hex sha256. */
const computeSourceHash = root => {
  const hash = createHash("sha256");
  for (const rel of sourceFiles(root)) {
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(resolve(root, rel.split("/").join(sep))));
    hash.update("\0");
  }
  return hash.digest("hex");
};

export {
  BUILD_INPUTS,
  CONFIG_FILES,
  EXCLUDED_DIRS,
  EXCLUDED_FILE,
  GATE_SCRIPTS,
  computeSourceHash,
  sourceFiles,
};
