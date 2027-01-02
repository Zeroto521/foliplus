import { mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { baselineStaleProblems } from "#script/build/bundle-stale.mjs";
import { computeSourceHash } from "#script/build/source-hash.mjs";
import { resolveVersion } from "#script/build/version.mjs";

const tmpRoots: string[] = [];
const mkTmp = (): string => {
  const dir = `${tmpdir()}/bundle-stale-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  tmpRoots.push(dir);
  return dir;
};

describe("baselineStaleProblems", () => {
  // The diff only means something when the baseline was captured from the same
  // dist the check reads and the dist was built from the sources under review.
  // These cases drive the detector directly (deps.manifest seam) so they do not
  // depend on the real checkout's build state. sourceHash and buildVersion are
  // read from the live helpers so the tests are honest about what "fresh" means.
  const LIVE_VERSION = resolveVersion();

  it("is silent when the baseline names every bundle and the manifest is fresh", () => {
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        {
          root,
          manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
        },
      ),
    ).toEqual([]);
  });

  it("names a bundle the baseline never captured", () => {
    // A "new" row never gates (no baseline byte count to grow past), so a real
    // component addition would skip the gate unless the staleness detector
    // names it. The message lists the offending bundle so the reader can
    // re-capture rather than re-derive which one drifted.
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "foliplus-LocateControl.min.js": 20 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("baseline is missing 1 bundle");
    expect(problems[0]).toContain("foliplus-LocateControl.min.js");
    expect(problems[0]).toContain("--emit=");
  });

  it("names every missing bundle, not just the first", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "b.min.js": 20, "c.min.css": 30 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("b.min.js");
    expect(problems[0]).toContain("c.min.css");
  });

  it("treats a bundle the baseline has but the dist lost as a missing row, not staleness", () => {
    // The reverse direction is the honest "missing" row the table already
    // shows; flagging it here would be redundant with the table's own verdict.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10, "b.min.js": 20 } },
        { "a.min.js": 10 },
        {
          root,
          manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
        },
      ),
    ).toEqual([]);
  });

  it("flags a manifest whose sourceHash does not match the current tree", () => {
    // The bytes being measured are not the bytes of the tree under review —
    // the diff would compare a stale build against a fresh baseline.
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: "b".repeat(64), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("different source tree");
    expect(problems[0]).toContain("sourceHash");
    expect(problems[0]).toContain("npm run build");
  });

  it("skips the sourceHash check when the manifest has no sourceHash (older build)", () => {
    // An older build script wrote no sourceHash — that is a tooling-gap
    // signal, not a staleness signal, and the size read below is still the
    // measurement of record.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root, manifest: { buildVersion: LIVE_VERSION } },
      ),
    ).toEqual([]);
  });

  it("flags a manifest whose buildVersion does not match this checkout", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: "0.0.0-other" },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("built as 0.0.0-other");
    expect(problems[0]).toContain("npm run build");
  });

  it("skips both source-drift checks when there is no manifest (bare baseline capture)", () => {
    // CI captures the base branch in a detached worktree that has no
    // manifest at all — that is not stale, it is the expected shape.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root, manifest: null },
      ),
    ).toEqual([]);
  });

  it("reports both drift classes together when both apply", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "b.min.js": 20 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: "0.0.0-other" },
      },
    );
    expect(problems.length).toBe(2);
    expect(problems[0]).toContain("baseline is missing");
    expect(problems[1]).toContain("built as");
  });

  it("tolerates a baseline without a files field (pre-emit capture)", () => {
    // A baseline capture predating the files schema has no recorded bundles, so
    // every bundle in the dist reads as missing — the check must not crash, and
    // the honest answer is the drift warning (the reader re-captures).
    const root = mkTmp();
    const problems = baselineStaleProblems(
      {},
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("baseline is missing 1 bundle");
  });
});

describe("readManifestOrNull (no deps.manifest seam)", () => {
  // Covers the real filesystem read path: when deps.manifest is not injected,
  // the detector reads <root>/foliplus/dist/manifest.json directly.
  it("returns the parsed manifest when the file exists and is valid JSON", () => {
    const root = mkTmp();
    const dir = join(root, "foliplus", "dist");
    mkdirSync(dir, { recursive: true });
    const manifest = { sourceHash: "a".repeat(64), buildVersion: "1.0.0" };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest), "utf-8");
    // Driven through baselineStaleProblems without deps.manifest override, so
    // readManifestOrNull reads the real file we just wrote.
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      { root },
    );
    // The manifest's sourceHash and buildVersion both mismatch the real tree,
    // so the detector names both.
    expect(problems.length).toBe(2);
    expect(problems[0]).toContain("different source tree");
    expect(problems[1]).toContain("built as 1.0.0");
  });

  it("returns null (and is silent) when the manifest does not exist", () => {
    const root = mkTmp();
    mkdirSync(join(root, "foliplus", "dist"), { recursive: true });
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root },
      ),
    ).toEqual([]);
  });

  it("returns null (and is silent) when the manifest is malformed JSON", () => {
    // A partial/interrupted build can leave a truncated manifest — readManifestOrNull
    // catches the JSON.parse throw and returns null, which the detector treats
    // as "no manifest" rather than as a hard failure.
    const root = mkTmp();
    const dir = join(root, "foliplus", "dist");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), "{ sourceHash: truncated", "utf-8");
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root },
      ),
    ).toEqual([]);
  });
});
