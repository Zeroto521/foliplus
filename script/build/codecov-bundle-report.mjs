// script/build/codecov-bundle-report — esbuild metafile to Codecov payload, so the upload keeps the official plugin's shape and units
/**
 * esbuild metafile → Codecov Bundle Analysis `OutputPayload` (version "3").
 *
 * Protocol source of truth:
 *   codecov/codecov-javascript-bundler-plugins
 *   - packages/bundler-plugin-core/src/types.ts        (OutputPayload)
 *   - packages/rollup-plugin/.../rollupBundleAnalysisPlugin.ts (shape of
 *     assets / chunks / modules as the official plugins emit them)
 *
 * Size units — deliberate, not interchangeable with the dual gates:
 *   assets.size     = raw output bytes (metafile `outputs[].bytes`)
 *   assets.gzipSize = real gzip length of the on-disk artifact (schema field
 *                     is gzip; never brotli, never a relabeled raw size)
 *   modules.size    = `bytesInOutput` (rendered contribution to the artifact)
 *
 * `inputs[].imports` edges are dropped on purpose: OutputPayload has no
 * dependency-edge field. Do not invent one — if the UI later needs edges,
 * that is a schema change upstream, not a local extension.
 */
import { readJsonOrNull } from "./read-input.mjs";
import { readFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

/** Codecov `bundleName` pattern (from bundler-plugin-core normalizeOptions). */
const BUNDLE_NAME_RE = /^[\w\d_:/@\.{}\[\]$-]+$/;

const PAYLOAD_VERSION = "3";

const CODECOV_PLUGIN = {
  name: "foliplus-codecov-bundle-adapter",
  version: "0.1.0",
};

const COMPRESSIBLE_RE = /\.(?:css|html|json|js|svg|txt|xml|xhtml)$/;

/** The bundler name Codecov groups these bundles under. */
const BUNDLER = "esbuild";

/**
 * One comparator inside a range alternative: `>=0.28.2`, `^1.2`, `1.x`, `*`.
 * Group 1 is the operator, groups 2-4 the numeric parts (a wildcard allowed in
 * any position), and a `-prerelease` / `+build` suffix is accepted and dropped:
 * the field this feeds names a version line, not a build.
 */
const COMPARATOR_RE =
  /^(<=|>=|<|>|=|\^|~)?\s*v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Compare two `[major, minor, patch]` triples. */
const compareTriples = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** One comparator's lowest admissible version as `[major, minor, patch]`, or
 *  null when it constrains only from above (`<2`, `<=2.0.0`) or names no
 *  version at all (`*`, `1.x`, a tag). */
const comparatorFloorOrNull = text => {
  const match = COMPARATOR_RE.exec(text.trim());
  if (!match) return null;
  const [, operator = "=", major, minor, patch] = match;
  if (!/^\d+$/.test(major)) return null;
  if ([minor, patch].some(part => part !== undefined && !/^\d+$/.test(part))) {
    return null; // `1.x` / `1.2.x` is a range, not a version
  }
  const parts = [Number(major), Number(minor ?? 0), Number(patch ?? 0)];
  if (operator === "<" || operator === "<=") return null;
  if (operator !== ">") return parts;
  // npm reads `>1.2.3` as 1.2.4 and `>1.2` as 1.3.0, so the floor is the next
  // version above the last part the range actually names.
  const depth = patch !== undefined ? 2 : minor !== undefined ? 1 : 0;
  const next = [...parts];
  next[depth] += 1;
  for (let i = depth + 1; i < next.length; i++) next[i] = 0;
  return next;
};

/**
 * The lowest version a declared dependency range admits, as `major.minor.patch`.
 *
 * A `package.json` may declare a bare version (`0.28.2`), a single-operator range
 * (`^0.28.2`, `~4.5.6`, `>=0.28.2`), a conjunction (`>=0.28.2 <0.29`) or several
 * alternatives (`^1.2.3 || ^2.0.0`). Reading the leading digits, as this used
 * to, turned a conjunction into `0.28.2 <0.29` — a range wearing a version's
 * name. Parsing the range answers the question the payload actually asks: which
 * version does this declaration start at?
 *
 * Returns null when the range names no lowest version — a tag (`latest`), a bare
 * wildcard (`*`, `1.x`), an upper bound with nothing below it (`<2.0.0`), or text
 * that is not a range at all. The caller reports "unknown" for those instead of
 * inventing a value.
 *
 * Hyphen ranges (`1.2.3 - 2.3.4`) are deliberately not parsed: with no operator
 * to attach to, the second version would be read as a floor and the upper bound
 * would come back as the answer, which is exactly the class of silent wrong value
 * this function exists to remove. They return null.
 *
 * @param {string} range the declared range
 * @returns {string | null}
 */
const versionFromRangeOrNull = range => {
  if (typeof range !== "string" || !range.trim()) return null;
  const floors = [];
  for (const alternative of range.split("||")) {
    const comparators = alternative.trim().split(/\s+/).filter(Boolean);
    // A hyphen range (or any bare `-` comparator) has no operator, so a
    // comparator-by-comparator read would treat its upper bound as a lower one.
    // Refuse rather than misreport.
    if (comparators.includes("-")) return null;
    if (comparators.length === 0) return null;
    let floor = null;
    for (const comparator of comparators) {
      const parts = comparatorFloorOrNull(comparator);
      if (!parts) continue;
      // A conjunction admits what its strictest lower bound admits.
      if (!floor || compareTriples(parts, floor) > 0) floor = parts;
    }
    if (!floor) return null;
    floors.push(floor);
  }
  // `floors` cannot be empty here: `split("||")` always yields at least one
  // alternative, and each one either returned above or pushed a floor.
  // Any alternative satisfies the range, so the lowest one is the floor.
  const lowest = floors.reduce((a, b) => (compareTriples(a, b) <= 0 ? a : b));
  return lowest.join(".");
};

/**
 * The esbuild version that produced the metafile, from dependency metadata.
 *
 * Never a literal: the payload used to pin `0.24.0` while package.json moved to
 * `^0.28.2`, so every upload attributed the bundles to a bundler that never ran.
 * The installed package is the exact truth (it is what esbuild wrote into the
 * metafile); the declared range is the fallback for a checkout whose
 * `node_modules` is not installed, reduced to its lowest admissible version by
 * `versionFromRangeOrNull` because a payload field holding a range is not a version.
 *
 * @param {string} root project root holding package.json / node_modules
 * @returns {string} a version string, or "unknown" when neither source exists
 */
const readEsbuildVersion = root => {
  const installed = readJsonOrNull(
    resolve(root, "node_modules", BUNDLER, "package.json"),
  );
  if (typeof installed?.version === "string" && installed.version) {
    return installed.version;
  }
  const pkg = readJsonOrNull(resolve(root, "package.json"));
  const declared = pkg?.devDependencies?.[BUNDLER] ?? pkg?.dependencies?.[BUNDLER];
  if (typeof declared === "string") {
    const version = versionFromRangeOrNull(declared);
    if (version) return version;
  }
  return "unknown";
};

/** Default gzip meter: real `zlib.gzip` over the file bytes. A metafile can
 *  reference a bundle that is no longer on disk (stale metafile / cleaned
 *  build), which must not throw an ENOENT stack into the report — report 0. */
const gzipSizeOfFile = filePath => {
  try {
    return gzipSync(readFileSync(filePath)).length;
  } catch {
    return 0;
  }
};

/**
 * Module path as the Codecov UI shows it: project-relative, POSIX separators,
 * `./`-prefixed when inside the tree (rollup-plugin convention). Absolute
 * inputs outside the root keep their path — same escape hatch as the official
 * plugin (`../` stays unprefixed).
 */
const normalizeModulePath = (modulePath, root) => {
  const abs = isAbsolute(modulePath) ? modulePath : resolve(root, modulePath);
  const rel = relative(root, abs);
  const posix = rel.split(sep).join("/");
  if (posix.startsWith("..")) return posix;
  return `./${posix}`;
};

/** Output filename only — assets[].name is a bare name in the official plugins. */
const assetName = outputPath => basename(outputPath);

/** Chunk id from the artifact filename (`foliplus-LayerControl.min.js` → `LayerControl`). */
const chunkIdFromOutput = outputPath => {
  const base = basename(outputPath);
  return base.replace(/\.min\.(js|css)$/, "").replace(/^foliplus-/, "");
};

/**
 * Shippable outputs: everything except source maps. Official plugins keep
 * images/fonts too (gzipSize null for those); foliplus dist is js/css today
 * but the filter must not silently drop a future asset.
 */
const isShippableOutput = outputPath => !outputPath.endsWith(".map");

/**
 * Build one Codecov OutputPayload from a merged esbuild metafile.
 *
 * @param {object} args
 * @param {object} args.metafile  merged esbuild metafile ({inputs, outputs})
 * @param {string} args.root      project root used to resolve paths / gzip files
 * @param {string} [args.bundleName]
 * @param {string} [args.bundlerVersion] esbuild version (defaults to the installed one)
 * @param {(absPath: string) => number} [args.gzipOf] injectable meter (tests)
 * @param {() => number} [args.now] injectable clock (tests)
 */
const buildCodecovPayload = ({
  metafile,
  root,
  bundleName = "foliplus",
  bundlerVersion = readEsbuildVersion(root),
  gzipOf = gzipSizeOfFile,
  now = () => Date.now(),
}) => {
  if (!BUNDLE_NAME_RE.test(bundleName)) {
    throw new Error(
      `bundleName \`${bundleName}\` does not match BUNDLE_NAME_RE (see codecov-bundle-report.mjs)`,
    );
  }
  if (!metafile?.outputs || typeof metafile.outputs !== "object") {
    throw new Error("metafile.outputs is required");
  }

  const builtAt = now();
  const assets = [];
  const chunks = [];
  /** module name → { name, size, chunkUniqueIds: Set } */
  const moduleMap = new Map();

  const outputKeys = Object.keys(metafile.outputs).filter(isShippableOutput).sort();

  outputKeys.forEach((outputKey, index) => {
    const output = metafile.outputs[outputKey];
    const artifactPath = isAbsolute(outputKey) ? outputKey : resolve(root, outputKey);
    const name = assetName(outputKey);
    const id = chunkIdFromOutput(outputKey);
    const uniqueId = `${index}-${id}`;

    // gzipSize is measured from the built file, not derived from metafile
    // numbers — the schema field is a compressed size and must look like one.
    const compressible = COMPRESSIBLE_RE.test(name);
    let gzipSize = null;
    if (compressible) {
      gzipSize = gzipOf(artifactPath);
    }

    assets.push({
      name,
      size: output.bytes ?? 0,
      gzipSize,
      // foliplus artifact names carry no content hash; keep the name as-is
      // so a later rename (if any) is a visible diff in the Codecov UI.
      normalized: name,
    });

    chunks.push({
      id,
      uniqueId,
      entry: Boolean(output.entryPoint),
      // No code-splitting in this pipeline: every emitted artifact is an
      // initial load unit for its control.
      initial: true,
      names: [id],
      files: [name],
      dynamicImports: [],
    });

    for (const [modulePath, contribution] of Object.entries(output.inputs ?? {})) {
      const modName = normalizeModulePath(modulePath, root);
      let entry = moduleMap.get(modName);
      if (!entry) {
        entry = { name: modName, size: 0, chunkUniqueIds: new Set() };
        moduleMap.set(modName, entry);
      }
      entry.size += contribution.bytesInOutput ?? 0;
      entry.chunkUniqueIds.add(uniqueId);
    }
  });

  // moduleMap keys are unique. Sort by code unit (not localeCompare) so the
  // payload is byte-stable across runner locales.
  const modules = [...moduleMap.values()]
    .map(m => ({
      name: m.name,
      size: m.size,
      chunkUniqueIds: [...m.chunkUniqueIds].sort(),
    }))
    .sort((a, b) => (a.name > b.name) - (a.name < b.name));

  return {
    version: PAYLOAD_VERSION,
    builtAt,
    duration: 0,
    bundleName,
    bundler: { name: BUNDLER, version: bundlerVersion },
    plugin: { ...CODECOV_PLUGIN },
    assets,
    chunks,
    modules,
  };
};

/** Serialize the payload the way the official plugins PUT it (no pretty-print). */
const payloadToJson = payload => JSON.stringify(payload);

export {
  BUNDLE_NAME_RE,
  BUNDLER,
  PAYLOAD_VERSION,
  buildCodecovPayload,
  chunkIdFromOutput,
  gzipSizeOfFile,
  normalizeModulePath,
  payloadToJson,
  readEsbuildVersion,
  versionFromRangeOrNull,
};
