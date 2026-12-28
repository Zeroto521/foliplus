// script/build/source-hash — one content hash of the JS/CSS sources, so --verify can tell a rebuilt dist from a stale one
/**
 * Why a content hash: dist/manifest.json used to record only the artifact
 * NAMES, so `--verify` proved the tree existed, never that it was built from
 * the sources in front of it. A source edit without a rebuild therefore passed
 * the gate, and the Python tests rendered the previous bundle.
 *
 * Algorithm: walk foliplus/js, foliplus/css and the build scripts the entry can
 * reach (see DERIVED INPUTS below), plus the root config files that drive the
 * build (package.json browserslist/deps and tsconfig.json), skip build outputs
 * (.build, dist, node_modules) and sourcemaps, sort by POSIX relative path,
 * then sha256 over `path \0 content \0` in that order. The path is part of the
 * digest, so renaming a module changes the hash even when no content byte does,
 * and the sorted order makes the result independent of directory enumeration
 * order.
 *
 * DERIVED INPUTS (why the build script list is not hand-written): the list used
 * to be a hand-maintained array, and it drifted — `script/args.mjs` is imported
 * by the build entry but was never listed, so editing the shared argv parser
 * left sourceHash unchanged and `--verify` accepted a dist built by the old
 * parser. A hand list cannot be kept correct by review; it can only be made
 * mechanically true. `buildInputs(root)` therefore walks the LOCAL import graph
 * of the one build entry (`script/build/build.mjs`) — static imports and
 * re-exports, dynamic `import()`, and the child-process targets the entry spawns
 * (`scan-registry.mjs`, which writes the shared registry) — and every reachable
 * local file becomes a build input. Over-approximating is deliberate: a script
 * the entry merely *runs* can still change what the build emits, so the safe
 * direction is to hash it. A reachable module therefore never needs a hand
 * entry, and source-hash.test.ts fails if a script/build file is neither
 * reachable nor classified as a gate.
 *
 * GATE_SCRIPTS are the checks and reporters AROUND the build (bundle gates,
 * codecov upload, dist verification, schema emission). They are not reachable
 * from the entry, so editing one must NOT churn sourceHash and force a rebuild.
 * The two sets are disjoint and jointly cover every script/build/*.mjs —
 * asserted, not assumed.
 *
 * Excludes dist/ because the manifest itself lives there (a hash that covered
 * its own output could never stabilize), and .build/ because those files are
 * regenerated on every build (the shared registry is generated from the sources
 * the hash already covers). Generated files are read by the build, never
 * imported, so they never enter the derived closure.
 *
 * Imports only fs/crypto/path on purpose: the gate and its tests must never load
 * esbuild just to read a hash.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The one build entry. `npm run build` runs exactly this file. */
const BUILD_ENTRY = "script/build/build.mjs";

/** Source trees whose content defines a bundle. */
const SOURCE_TREES = ["foliplus/js", "foliplus/css"];

/** Checks and reporters around the build; not reachable from BUILD_ENTRY, so
 *  excluded from sourceHash. No script is in both lists, and together they
 *  cover every script/build/*.mjs — asserted in source-hash.test.ts. A new
 *  script has to be reachable from the entry or listed here, and a listed
 *  script that becomes reachable fails the guard instead of silently changing
 *  what a rebuild means. */
const GATE_SCRIPTS = [
  "script/build/bundle-fuse.mjs",
  "script/build/bundle-size-check.mjs",
  "script/build/bundle-size-lib.mjs",
  "script/build/bundle-stale.mjs",
  "script/build/codecov-bundle-report.mjs",
  "script/build/codecov-bundle-upload.mjs",
  "script/build/emit-component-registry.mjs",
  "script/build/emit-config-schema.mjs",
  "script/build/emit-whitespace.mjs",
  "script/build/prettier-config.mjs",
];

/**
 * Every local module specifier a build script can reach at run time.
 *
 * Anchored at line start (static import/re-export) or on the import keyword, so
 * an example inside a line comment (`// export { A } from "./mod.js"`) is not an
 * edge. Bare specifiers (`esbuild`, `sonda`, `node:fs`) are not local and never
 * become inputs. A specifier that does not resolve to a file is dropped by the
 * caller, so a comment that does look like an edge can only ever over-include —
 * never hide a real one.
 */
const IMPORT_SPECIFIER_PATTERNS = [
  // import { a, b as c } from "./x.mjs"  |  export * from "./x.mjs"  (multi-line)
  /^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']/gm,
  // import "./side-effect.mjs"
  /^\s*import\s*["'](\.{1,2}\/[^"']+)["']/gm,
  // const mod = await import("./dynamic.mjs")
  /\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
  // spawnSync(process.execPath, [resolve(import.meta.dirname, "child.mjs")])
  /\b(?:spawnSync|spawn|execFileSync|execFile)\s*\(\s*process\.execPath\s*,\s*\[\s*resolve\(\s*import\.meta\.dirname\s*,\s*["']([^"']+\.mjs)["']/g,
];

/** Repo-relative POSIX path of `abs` under `root`. */
const posixRelative = (root, abs) => relative(root, abs).split(sep).join("/");

/** Local module specifiers mentioned by `source`, in file order. */
const localSpecifiers = source => {
  const specs = [];
  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) specs.push(match[1]);
  }
  return specs;
};

/**
 * The build's script inputs for `root`: every local file reachable from
 * BUILD_ENTRY through imports, dynamic imports and spawned build scripts,
 * plus BUILD_ENTRY itself, sorted.
 *
 * A specifier that names no existing file is skipped (a doc comment may mention
 * one; the build would fail on a real missing import long before the hash
 * mattered), and a specifier that escapes `root` is ignored.
 */
const buildInputScripts = root => {
  const seen = new Set([BUILD_ENTRY]);
  const queue = [BUILD_ENTRY];
  while (queue.length > 0) {
    const rel = queue.shift();
    const abs = resolve(root, rel);
    if (!existsSync(abs)) continue;
    for (const spec of localSpecifiers(readFileSync(abs, "utf-8"))) {
      const target = posixRelative(root, resolve(dirname(abs), spec));
      if (seen.has(target) || target.startsWith("..")) continue;
      if (!existsSync(resolve(root, target))) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return [...seen].sort();
};

/** The build's inputs for `root`: the source trees plus the derived build
 *  scripts. Derived per root, never a module-level constant, so a temp root in
 *  a test is hashed from its own graph. */
const buildInputs = root => [...SOURCE_TREES, ...buildInputScripts(root)].sort();

/** Root config files read by the build (browserslist/deps, TS settings).
 *  Hand-maintained by design: unlike the script inputs there is no single
 *  directory for root configs, and a config is read by name rather than
 *  imported. When you teach a build script to read a new root config, add it
 *  here in the SAME commit — source-hash.test.ts scans script/build for root
 *  config references and fails if one is missing. */
const CONFIG_FILES = ["package.json", "tsconfig.json"];

/** Directories that are build outputs, never inputs. */
const EXCLUDED_DIRS = new Set([".build", "dist", "node_modules"]);

/** Sourcemaps are build side products, not source. */
const EXCLUDED_FILE_RE = /\.map$/;

/** Every source file under `root`, as repo-relative POSIX paths, sorted.
 *  Directory prefixes are walked; file prefixes are single files. */
const sourceFiles = root => {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, rel);
      else if (!EXCLUDED_FILE_RE.test(entry.name)) files.push(rel);
    }
  };
  for (const prefix of buildInputs(root)) {
    const target = resolve(root, prefix);
    if (!existsSync(target)) continue;
    if (statSync(target).isDirectory()) walk(target, prefix);
    else if (!EXCLUDED_FILE_RE.test(prefix)) files.push(prefix);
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
  BUILD_ENTRY,
  CONFIG_FILES,
  EXCLUDED_DIRS,
  EXCLUDED_FILE_RE,
  GATE_SCRIPTS,
  SOURCE_TREES,
  buildInputScripts,
  buildInputs,
  computeSourceHash,
  localSpecifiers,
  sourceFiles,
};
