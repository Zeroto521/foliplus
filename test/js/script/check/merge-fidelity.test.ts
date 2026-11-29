// test/js/script/check/merge-fidelity.test.ts - a branch's merge of main must not silently revert main's changes
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  findMergeReverts,
  main,
  parseArgs,
  runCli,
} from "#script/check/merge-fidelity.mjs";

type Violation = { commit: string; file: string; summary: string; kind: string };

const detect = (opts: {
  repo: string;
  base?: string;
  main: string;
  allowlist?: string[];
}): Violation[] => {
  const result = findMergeReverts(opts);
  if ("error" in result) throw new Error(result.error);
  return result;
};

// Real incident: #1444's merge of origin/main reverted #1442, which had just
// landed on main - the conflict resolution kept the branch side and silently
// dropped a main-only change. This guard detects exactly that class: a merge
// whose result does not carry forward a file that main changed since the
// merge-base. The fixtures below build real throwaway git repos.

type Repo = { repo: string; git: (args: string[], cwd?: string) => string };

const makeRepo = (): Repo => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-"));
  const git = (args: string[], cwd = repo) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  git(["init", "-q"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  return { repo, git };
};

type Fixture = {
  repo: string;
  git: (a: string[], cwd?: string) => string;
  baseRef: string;
  mainRef: string;
};

const buildMergedRepo = (opts: {
  branchTouchF?: boolean;
  branchTouchG?: boolean;
  branchTouchNested?: boolean;
  mainTouchF?: boolean;
  mainTouchG?: boolean;
  mainTouchNested?: boolean;
  postMergeMainF?: string;
  postMergeBranchF?: string;
  resolve?: (git: (a: string[], cwd?: string) => string, repo: string) => void;
  resolveMainSide?: boolean;
  resolveBranchSide?: boolean;
}): Fixture => {
  const { repo, git } = makeRepo();
  writeFileSync(join(repo, "F.txt"), "v1\n");
  writeFileSync(join(repo, "G.txt"), "g1\n");
  mkdirSync(join(repo, "nested"));
  writeFileSync(join(repo, "nested", "F.txt"), "n1\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const baseRef = git(["rev-parse", "HEAD"]).trim();
  git(["checkout", "-q", "-b", "br"]);
  if (opts.branchTouchF) writeFileSync(join(repo, "F.txt"), "v1b\n");
  if (opts.branchTouchG) writeFileSync(join(repo, "G.txt"), "g1b\n");
  if (opts.branchTouchNested) writeFileSync(join(repo, "nested", "F.txt"), "n1b\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "branch change"]);
  git(["checkout", "-q", "-b", "mainline", baseRef]);
  if (opts.mainTouchF) writeFileSync(join(repo, "F.txt"), "v2\n");
  if (opts.mainTouchG) writeFileSync(join(repo, "G.txt"), "g2\n");
  if (opts.mainTouchNested) writeFileSync(join(repo, "nested", "F.txt"), "n2\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "main change"]);
  let mainRef = git(["rev-parse", "HEAD"]).trim();
  git(["checkout", "-q", "br"]);
  try {
    git(["merge", "mainline"]);
  } catch {
    if (opts.resolveMainSide) {
      git(["checkout", "--theirs", "."]);
      git(["add", "-A"]);
      git(["commit", "-q", "--no-edit"]);
    } else if (opts.resolveBranchSide) {
      git(["checkout", "--ours", "."]);
      git(["add", "-A"]);
      git(["commit", "-q", "--no-edit"]);
    } else if (opts.resolve) {
      opts.resolve(git, repo);
    } else {
      throw new Error("merge conflicted but no resolve strategy given");
    }
  }
  if (opts.postMergeMainF !== undefined) {
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), opts.postMergeMainF);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "main advances after branch merge"]);
    mainRef = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", "br"]);
  }
  if (opts.postMergeBranchF !== undefined) {
    writeFileSync(join(repo, "F.txt"), opts.postMergeBranchF);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "branch change after merge"]);
  }
  return { repo, git, baseRef, mainRef };
};

describe("findMergeReverts (pure detection)", () => {
  it("detects a silent revert: main changed F, branch did not touch it, merge dropped it", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
      mainTouchG: true,
      resolve: (git, repo) => {
        git(["checkout", "--theirs", "G.txt"], repo);
        git(["checkout", "HEAD", "--", "F.txt"], repo);
        git(["add", "-A"]);
        git(["commit", "-q", "--no-edit"]);
      },
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "merge dropped main's F.txt change").toBeTruthy();
    expect(f?.summary).toContain("F.txt");
  }, 30000);

  it("detects a conflict resolved toward the branch side dropping a main change", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchF: true,
      branchTouchG: true,
      mainTouchF: true,
      mainTouchG: true,
      resolveBranchSide: true,
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "merge kept branch side over main's F.txt change").toBeTruthy();
    expect(f?.summary).toContain("F.txt");
  }, 30000);

  it("does not flag a conflict resolution that combines both sides", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchF: true,
      mainTouchF: true,
      resolve: (git, repo) => {
        writeFileSync(join(repo, "F.txt"), "v1b+v2\n");
        git(["add", "-A"]);
        git(["commit", "-q", "--no-edit"]);
      },
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    expect(violations).toEqual([]);
  }, 30000);

  it("detects a combined resolution that still drops main's hunk", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchF: true,
      mainTouchF: true,
      resolve: (git, repo) => {
        writeFileSync(join(repo, "F.txt"), "v1b+extra\n");
        git(["add", "-A"]);
        git(["commit", "-q", "--no-edit"]);
      },
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "combined resolution dropped main's v2 hunk").toBeTruthy();
    expect(f?.summary).toContain("F.txt");
  }, 30000);

  it("does not flag a legal branch edit after a clean merge", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
      postMergeBranchF: "v3\n",
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    expect(violations).toEqual([]);
  }, 30000);

  it("does not flag a clean merge that carries main's change forward", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    expect(violations).toEqual([]);
  }, 30000);

  it("computes merge-base(origin/main, HEAD) when no base override is supplied", () => {
    const { repo, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
    });
    const violations = detect({ repo, main: mainRef });
    expect(violations).toEqual([]);
  }, 30000);

  it("reports a main change that landed after the branch's last merge", () => {
    const { repo, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
      postMergeMainF: "v3\n",
    });
    const violations = detect({ repo, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "PR head lacks main's newer F.txt change").toBeTruthy();
    expect(f?.kind).toBe("head-diff");
    expect(f?.summary).toContain("F.txt");
  }, 30000);

  it("detects a revert of a change already present in the merged main parent", () => {
    const { repo, mainRef } = buildMergedRepo({
      branchTouchF: true,
      mainTouchF: true,
      resolveBranchSide: true,
    });
    const violations = detect({ repo, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "merge result dropped a change from its main parent").toBeTruthy();
    expect(f?.summary).toContain("F.txt");
  }, 30000);

  it("suppresses an explicitly allowlisted file using Windows path separators", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchNested: true,
      mainTouchNested: true,
      resolveBranchSide: true,
    });
    const before = detect({ repo, base: baseRef, main: mainRef });
    expect(before.find(v => v.file === "nested/F.txt")).toBeTruthy();
    const after = detect({
      repo,
      base: baseRef,
      main: mainRef,
      allowlist: ["nested\\F.txt"],
    });
    expect(after).toEqual([]);
  }, 30000);
});

describe("parseArgs / help", () => {
  it("parses --base and --main and --cwd", () => {
    const opts = parseArgs([
      "--base=abc",
      "--main=def",
      "--cwd=/repo",
      "--allowlist=allow.json",
    ]);
    expect(opts.base).toBe("abc");
    expect(opts.main).toBe("def");
    expect(opts.cwd).toBe("/repo");
    expect(opts.allowlist).toBe("allow.json");
  }, 30000);

  it("main prints help and returns 0 with --help", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(parseArgs(["--help"]));
      expect(code).toBe(0);
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  }, 30000);
});

describe("main (CLI, real throwaway git repo)", () => {
  it("exits 1 listing the reverted file when a merge reverts main", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
      mainTouchG: true,
      resolve: (git, repo) => {
        git(["checkout", "--theirs", "G.txt"], repo);
        git(["checkout", "HEAD", "--", "F.txt"], repo);
        git(["add", "-A"]);
        git(["commit", "-q", "--no-edit"]);
      },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([`--cwd=${repo}`, `--base=${baseRef}`, `--main=${mainRef}`]),
      );
      expect(code).toBe(1);
      const printed = log.mock.calls.map(c => c.join(" ")).join("\n");
      expect(printed).toContain("F.txt");
    } finally {
      log.mockRestore();
    }
  }, 30000);

  it("honors a reviewed allowlist file and exits 0", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchNested: true,
      mainTouchNested: true,
      resolveBranchSide: true,
    });
    const allowPath = join(repo, "allow.json");
    writeFileSync(
      allowPath,
      JSON.stringify([
        { file: "nested\\F.txt", reason: "intentional conflict resolution" },
      ]),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          `--main=${mainRef}`,
          `--allowlist=${allowPath}`,
        ]),
      );
      expect(code).toBe(0);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  }, 30000);

  it("exits 0 on a clean merge", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([`--cwd=${repo}`, `--base=${baseRef}`, `--main=${mainRef}`]),
      );
      expect(code).toBe(0);
    } finally {
      log.mockRestore();
    }
  }, 30000);
});

describe("CI wiring", () => {
  it("checks out full history for lint so origin/main and merge commits exist", () => {
    const workflow = readFileSync(
      resolve(".github/workflows/test.yaml"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const lint = workflow.match(/\n  lint:\n([\s\S]*?)(?=\n  [a-z][\w-]*:\n)/)?.[1];
    expect(lint).toBeTruthy();
    expect(lint).toContain("fetch-depth: 0");
  });
});

describe("runCli", () => {
  it("runs main only when entry matches the module URL", () => {
    const { repo, mainRef } = buildMergedRepo({
      branchTouchG: true,
      mainTouchF: true,
    });
    const self = resolve("script/check/merge-fidelity.mjs");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      runCli([`--cwd=${repo}`, `--main=${mainRef}`], self, self);
      runCli([], "/some/other/entry.mjs", self);
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  }, 30000);
});
