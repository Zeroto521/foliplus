// test/js/script/check/merge-fidelity.content.test.ts - hunk-level preservation and merge-parent edge cases
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findMergeReverts,
  patchHunks,
  patchPreservesMain,
} from "#script/check/merge-fidelity.mjs";

type Repo = { repo: string; git: (args: string[]) => string };

const makeRepo = (): Repo => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-content-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" });
  git(["init", "-q"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  return { repo, git };
};

const commit = (git: Repo["git"], message: string) => {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]).trim();
};

const detect = (opts: { repo: string; main: string; base?: string }) => {
  const result = findMergeReverts(opts);
  if ("error" in result) throw new Error(result.error);
  return result;
};

describe("patch hunk preservation", () => {
  it("parses added and removed lines while ignoring patch metadata", () => {
    const patch = [
      "diff --git a/F.txt b/F.txt",
      "--- a/F.txt",
      "+++ b/F.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      " context",
    ].join("\n");
    expect(patchHunks(patch)).toEqual([{ added: ["new"], removed: ["old"] }]);
  });

  it("accepts added lines with branch-side affixes in order", () => {
    const patch = ["@@ -1 +1 @@", "+first", "@@ -3 +3 @@", "+second"].join("\n");
    expect(patchPreservesMain(patch, "prefix first suffix\nsecond extra\n")).toBe(true);
    expect(patchPreservesMain(patch, "second\nfirst\n")).toBe(false);
  });

  it("treats deletion-only hunks as preserved only when the line is absent", () => {
    const patch = "@@ -1 +0,0 @@\n-remove\n";
    expect(patchPreservesMain(patch, "keep\n")).toBe(true);
    expect(patchPreservesMain(patch, "remove\nkeep\n")).toBe(false);
  });

  it("returns null for patches without textual hunks", () => {
    expect(patchPreservesMain("Binary files differ\n", "binary")).toBeNull();
  });
});

describe("content-level merge fidelity", () => {
  it("flags a combined resolution that preserves one main hunk but drops another", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "a\nb\nc\nd\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "F.txt"), "aB\nb\nc\ndB\n");
    commit(git, "branch edits first and last lines");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "aM\nb\nc\ndM\n");
    const mainRef = commit(git, "main edits first and last lines");
    git(["checkout", "-q", "br"]);
    try {
      git(["merge", "mainline"]);
      throw new Error("expected overlapping edits to conflict");
    } catch (error) {
      if (error instanceof Error && error.message.includes("expected overlapping")) {
        throw error;
      }
    }
    writeFileSync(join(repo, "F.txt"), "aB+aM\nb\nc\ndB+extra\n");
    git(["add", "-A"]);
    git(["commit", "-q", "--no-edit"]);
    const violations = detect({ repo, main: mainRef, base });
    expect(
      violations.find(v => v.file === "F.txt" && v.kind === "merge-result"),
    ).toBeTruthy();
  }, 30000);

  it("carries a main deletion through a clean merge and permits a later PR edit", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "remove\nkeep\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commit(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "keep\n");
    const mainRef = commit(git, "main removes line");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "remove again\nkeep\n");
    commit(git, "legal post-merge branch edit");
    expect(detect({ repo, main: mainRef, base })).toEqual([]);
  }, 30000);

  it("detects a newer main deletion missing from the PR head", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "remove\nkeep\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commit(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commit(git, "main baseline");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "keep\n");
    const mainRef = commit(git, "main removes line after merge");
    git(["checkout", "-q", "br"]);
    const violations = detect({ repo, main: mainRef });
    expect(
      violations.find(v => v.file === "F.txt" && v.kind === "head-diff"),
    ).toBeTruthy();
  }, 30000);

  it("reports a repeated reverted file only once across multiple merges", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commit(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "v2\n");
    commit(git, "main changes F to v2");
    git(["checkout", "-q", "br"]);
    git(["merge", "--no-commit", "mainline"]);
    git(["checkout", "HEAD", "--", "F.txt"]);
    git(["commit", "-q", "--no-edit"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "v3\n");
    const mainRef = commit(git, "main changes F to v3");
    git(["checkout", "-q", "br"]);
    try {
      git(["merge", "--no-commit", "mainline"]);
    } catch {
      // The repeated revert conflicts; resolve it back to the branch side below.
    }
    git(["checkout", "HEAD", "--", "F.txt"]);
    git(["commit", "-q", "--no-edit"]);
    const violations = detect({ repo, main: mainRef, base });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ file: "F.txt", kind: "merge-result" });
  }, 30000);

  it("skips merges whose parents are both descendants of main", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    const base = commit(git, "base");
    git(["branch", "mainline", base]);
    git(["checkout", "-q", "-b", "br", base]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commit(git, "branch changes G");
    git(["checkout", "-q", "-b", "other", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commit(git, "other changes H");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "other"]);
    expect(detect({ repo, main: "mainline", base })).toEqual([]);
  }, 30000);

  it("reports unrelated merge parents without a merge-base", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br", base]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    const mainRef = commit(git, "branch changes G");
    git(["checkout", "-q", "--orphan", "other"]);
    git(["rm", "-rf", "."]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commit(git, "unrelated root");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "--allow-unrelated-histories", "other"]);
    const result = findMergeReverts({ repo, main: mainRef, base });
    expect(result).toMatchObject({
      error: expect.stringContaining("git merge-base failed for parents of"),
    });
  }, 30000);

  it("recognizes main as the first merge parent without a false positive", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commit(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commit(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "v2\n");
    const mainRef = commit(git, "main changes F");
    git(["merge", "-q", "br"]);
    expect(detect({ repo, main: mainRef })).toEqual([]);
  }, 30000);
});
