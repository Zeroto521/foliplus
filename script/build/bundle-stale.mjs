// script/build/bundle-stale — is this baseline still a valid reference for this dist?
/**
 * Two failure classes the size gates must answer before they trust a diff:
 *
 *   1. baseline drift — a bundle is in the dist but absent from the baseline
 *      capture. The diff lands it in the "new" bucket, which never gates
 *      (there is no baseline byte count to grow past), so a real component
 *      addition would silently skip the gate unless it is named here.
 *   2. source drift — `dist/manifest.json` records the `sourceHash` and
 *      `buildVersion` of the build that produced the dist, so a mismatch means
 *      the sources changed after the last build and the bytes being measured
 *      are not the bytes of the tree under review.
 *
 * The `--enforce` flag decides whether these are a warning (CI report step,
 * where the verdict has to reach the PR first) or a hard failure (the Enforce
 * step and the local `make bundle-size-check` default). Detection lives here
 * so the two callers cannot drift apart.
 *
 * `deps.manifest` is the test seam — inject the parsed manifest to drive the
 * source-drift verdict without writing a real manifest to disk.
 */
import { computeSourceHash } from "./source-hash.mjs";
import { resolveVersion } from "./version.mjs";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Read `<root>/foliplus/dist/manifest.json`, or null when absent/unreadable.
 *  A missing manifest is not itself stale — a baseline capture from a bare
 *  checkout has no manifest at all — so the caller distinguishes "no manifest"
 *  (skip source-drift) from "manifest says stale" (fail/warn). */
const readManifestOrNull = root => {
  const path = resolve(root, "foliplus/dist", "manifest.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
};

/**
 * Every reason this baseline/dist pair is not a valid diff. Empty means fresh.
 *
 * @param {{ files?: Record<string, number> }} baseline
 *   Parsed baseline capture (from `--emit`).
 * @param {Record<string, number>} current
 *   Current dist sizes (from `readSizes`).
 * @param {{ root: string, manifest?: unknown }} deps
 *   `root` is the tree being measured; `manifest` overrides the manifest read.
 * @returns {string[]} human-readable problems; empty = fresh.
 */
const baselineStaleProblems = (baseline, current, deps = {}) => {
  const problems = [];
  const recorded = baseline?.files ?? {};
  // (1) Drift — a bundle the baseline never captured. A "new" row never gates,
  // so naming it here is what keeps an addition from slipping the gate.
  // Reverse direction (baseline has a bundle the dist lost) is the honest
  // "missing" row the table already shows, so it is not duplicated here.
  const missing = Object.keys(current)
    .filter(f => !(f in recorded))
    .sort();
  if (missing.length) {
    problems.push(
      `baseline is missing ${missing.length} bundle(s) the dist has — capture was taken before they existed; re-capture with ` +
        `\`--emit=<path>\`:\n  ${missing.join("\n  ")}`,
    );
  }
  // (2) Source drift — the dist was built from different sources than the tree
  // now being reviewed. Reuses dist-verify's freshness answer (sourceHash vs a
  // recomputed hash) rather than re-deriving it; a manifest with no sourceHash
  // comes from an older build script and is not a staleness signal.
  const manifest =
    deps.manifest !== undefined ? deps.manifest : readManifestOrNull(deps.root);
  if (manifest && typeof manifest === "object") {
    const tree = computeSourceHash(deps.root);
    if (manifest.sourceHash && manifest.sourceHash !== tree) {
      problems.push(
        `dist was built from a different source tree — manifest.sourceHash ${manifest.sourceHash} but the current tree hashes to ${tree}; re-run \`npm run build\` before diffing`,
      );
    }
    const live = resolveVersion();
    if (manifest.buildVersion && manifest.buildVersion !== live) {
      problems.push(
        `dist was built as ${manifest.buildVersion} but this checkout is ${live} — re-run \`npm run build\` before diffing`,
      );
    }
  }
  return problems;
};

export { baselineStaleProblems, readManifestOrNull };
