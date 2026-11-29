// test/js/script/check/merge-fidelity.errors.test.ts - defensive git, allowlist, and CLI error paths
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  blobId,
  diffSummary,
  fileContent,
  filesChanged,
  findMergeReverts,
  loadAllowlist,
  main,
  mergeTreeOf,
  normalizeRepoPath,
  parentsOf,
  parseArgs,
} from "#script/check/merge-fidelity.mjs";

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-errors-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" });
  git(["init", "-q"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(repo, "F.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["branch", "mainline"]);
  return { repo, git };
};

describe("low-level git helpers", () => {
  it("normalizes Windows separators and a leading ./", () => {
    expect(normalizeRepoPath("./nested\\F.txt")).toBe("nested/F.txt");
  });

  it("returns empty fallbacks when git cannot resolve a revision or path", () => {
    const { repo } = makeRepo();
    expect(filesChanged("missing", "HEAD", repo)).toBeNull();
    expect(diffSummary("missing", "HEAD", "F.txt", repo)).toBeNull();
    expect(parentsOf("missing", repo)).toEqual([]);
    expect(fileContent("missing", "F.txt", repo)).toBe("");
    expect(blobId("missing", "F.txt", repo)).toBeNull();
  });

  it("returns null when merge-tree cannot resolve its inputs", () => {
    const { repo } = makeRepo();
    expect(mergeTreeOf("missing", "mainline", "HEAD", repo)).toBeNull();
  });

  it("reads file content and blob ids for valid revisions", () => {
    const { repo, git } = makeRepo();
    expect(fileContent("HEAD", "F.txt", repo)).toBe("base\n");
    expect(blobId("HEAD", "F.txt", repo)).toBe(git(["rev-parse", "HEAD:F.txt"]).trim());
    expect(parentsOf("HEAD", repo)).toEqual([]);
  });
});

describe("allowlist validation", () => {
  it("accepts an absent allowlist and normalizes a relative file", () => {
    const { repo } = makeRepo();
    expect(loadAllowlist(null, repo)).toEqual(new Set());
    writeFileSync(
      join(repo, "allow.json"),
      JSON.stringify([{ file: ".\\nested\\F.txt", reason: "reviewed" }]),
    );
    expect(loadAllowlist("allow.json", repo)).toEqual(new Set(["nested/F.txt"]));
  });

  it("accepts an absolute allowlist path", () => {
    const { repo } = makeRepo();
    const allowPath = join(repo, "allow.json");
    writeFileSync(allowPath, JSON.stringify([{ file: "F.txt", reason: "reviewed" }]));
    expect(loadAllowlist(allowPath, repo)).toEqual(new Set(["F.txt"]));
  });

  it("rejects a non-array document", () => {
    const { repo } = makeRepo();
    writeFileSync(join(repo, "allow.json"), JSON.stringify({}));
    expect(() => loadAllowlist("allow.json", repo)).toThrow(
      "merge-fidelity allowlist must be a JSON array",
    );
  });

  it("requires a non-empty file and reason on every entry", () => {
    const { repo } = makeRepo();
    writeFileSync(
      join(repo, "allow.json"),
      JSON.stringify([{ file: "F.txt", reason: "" }]),
    );
    expect(() => loadAllowlist("allow.json", repo)).toThrow(
      "each merge-fidelity allowlist entry needs { file, reason }",
    );
  });
});

describe("argument and environment errors", () => {
  it("reports an unknown argument", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      parseArgs(["--unknown"]);
      expect(error).toHaveBeenCalledWith("[merge-fidelity] unknown arg: --unknown");
    } finally {
      error.mockRestore();
    }
  });

  it("returns 2 when the allowlist cannot be read", () => {
    const { repo } = makeRepo();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(parseArgs(["--cwd=" + repo, "--allowlist=missing.json"]))).toBe(2);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it("returns 2 when git cannot establish the global merge-base", () => {
    const { repo } = makeRepo();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(parseArgs(["--cwd=" + repo, "--main=missing"]))).toBe(2);
      expect(error).toHaveBeenCalledWith(
        "[merge-fidelity] git merge-base failed for missing..HEAD in " + repo,
      );
    } finally {
      error.mockRestore();
    }
  });
});

describe("findMergeReverts defensive branches", () => {
  it("reports a missing global merge-base", () => {
    const { repo } = makeRepo();
    expect(findMergeReverts({ repo, main: "missing" })).toEqual({
      error: "git merge-base failed for missing..HEAD",
    });
  });

  it("reports an invalid merge-list base", () => {
    const { repo } = makeRepo();
    expect(findMergeReverts({ repo, main: "mainline", base: "missing" })).toEqual({
      error: "git rev-list --merges failed for missing..HEAD",
    });
  });

  it("returns no violations when the branch has no merge commits", () => {
    const { repo } = makeRepo();
    expect(findMergeReverts({ repo, main: "mainline" })).toEqual([]);
  });
});
