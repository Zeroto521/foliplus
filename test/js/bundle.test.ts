/**
 * Structural guards for the bundle workflow's classifier + single job / two tracks.
 *
 * The split is easy to regress: a step that reads `base-sizes.json` / `--baseline`
 * accidentally left ungated runs on a main push, exits non-zero (no base
 * captured), and makes the baseline upload red for reasons that have nothing
 * to do with the upload. These asserts lock the partition and the docs-only
 * fast path.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const raw = readFileSync(resolve(".github/workflows/bundle.yaml"), "utf8");
const jobsBlock = raw.slice(raw.search(/^jobs:/m));
const CODE_GATE = "if: needs.classify.outputs.code == 'true'";
const PR_GATE = `${CODE_GATE} && github.event.pull_request`;

/** Offsets of each step head (`- name:` / `- uses:` / `- run:`) in the job. */
const stepStarts = [...jobsBlock.matchAll(/^ {6}- (?:name|uses|run):/gm)].map(
  m => m.index,
);

const stepAt = (i: number) =>
  jobsBlock.slice(stepStarts[i], stepStarts[i + 1] ?? jobsBlock.length);

/** First step whose body includes the exact substring. */
const stepContaining = (needle: string) =>
  stepStarts.map((_, i) => stepAt(i)).find(s => s.includes(needle));

describe("bundle.yaml classifier + single job / two tracks", () => {
  it("exposes the PR, main-push, and manual triggers", () => {
    expect(raw).toMatch(/^ {2}pull_request:\s*$/m);
    expect(raw).toMatch(/^ {2}push:\s*$/m);
    expect(raw).toMatch(/^ {4}branches: \[main\]/m);
    expect(raw).toMatch(/^ {2}workflow_dispatch:\s*$/m);
  });

  it("defines a classifier and exactly one bundle job", () => {
    const jobKeys = [...jobsBlock.matchAll(/^ {2}([a-zA-Z_]\w*):\s*$/gm)].map(
      m => m[1],
    );
    expect(jobKeys).toEqual(["classify", "bundle"]);
    expect(jobsBlock).toContain("name: classify-bundle");
    expect(jobsBlock).toContain("uses: ./.github/actions/classify-diff");
    expect(jobsBlock).toContain("code: ${{ steps.diff.outputs.code }}");
  });

  it("gates every bundle step on the code classifier", () => {
    const bundleBlock = jobsBlock.slice(jobsBlock.indexOf("\n  bundle:"));
    const starts = [...bundleBlock.matchAll(/^ {6}- (?:name|uses|run):/gm)].map(
      m => m.index,
    );
    expect(starts.length).toBeGreaterThan(0);
    for (let i = 0; i < starts.length; i++) {
      const step = bundleBlock.slice(starts[i], starts[i + 1] ?? bundleBlock.length);
      expect(step).toContain(CODE_GATE);
    }
  });

  it("gates every baseline reader on code plus pull_request or merge_group", () => {
    const capture = stepContaining("--emit=base-sizes.json");
    const report = stepContaining("--report=bundle-report.md");
    const enforce = stepContaining("--baseline=base-sizes.json --enforce");
    expect(capture).toBeDefined();
    expect(enforce).toBeDefined();
    for (const step of [capture, enforce]) {
      expect(step).toContain(
        `${CODE_GATE} && (github.event.pull_request || github.event.merge_group)`,
      );
    }
    expect(report).toContain(PR_GATE);
    expect(capture).toContain("FOLIPLUS_BASE:");
    expect(capture).toContain("github.event.merge_group.base_sha");
    expect(capture).toContain("format('origin/{0}', github.base_ref)");
  });

  it("gates the treemap artifact, sticky comment, and treemap link on code plus PR", () => {
    expect(stepContaining("upload-artifact")).toContain(PR_GATE);
    expect(stepContaining("sticky-pull-request-comment")).toContain(PR_GATE);
    expect(stepContaining("Link treemap report")).toContain(PR_GATE);
  });

  it("runs the Codecov upload on code tracks (fail-soft on PR and merge_group)", () => {
    const upload = stepContaining("codecov-bundle-upload.mjs");
    expect(upload).toBeDefined();
    expect(upload).toContain(CODE_GATE);
    expect(upload).toContain(
      "continue-on-error: ${{ github.event_name == 'pull_request' || github.event_name == 'merge_group' }}",
    );
  });

  it("runs fuse on code tracks without an event gate", () => {
    const fuse = stepContaining("bundle-fuse.mjs");
    expect(fuse).toContain(CODE_GATE);
    expect(fuse).not.toContain("github.event.pull_request");
    expect(fuse).not.toContain("github.event.merge_group");
  });
});
