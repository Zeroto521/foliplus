// test/js/script/check/merge-fidelity.test.ts - a branch's merge of main must not silently revert main's changes
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  allowlistAtRef,
  blobId,
  diffSummary,
  fileContent,
  filesChanged,
  findMergeReverts,
  loadAllowlist,
  loadAllowlistPins,
  main,
  mergeTreeOf,
  normalizeRepoPath,
  parentsOf,
  parseArgs,
  patchHunks,
  patchPreservesMain,
  runCli,
  scanMergeReverts,
  staleAllowlist,
  staleNewEntries,
} from "#script/check/merge-fidelity.mjs";

type Violation = { commit: string; file: string; summary: string; kind: string };

const detect = (opts: {
  repo: string;
  base?: string;
  main: string;
  allowlist?: string[];
  pins?: Map<string, string | null>;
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

const commitRepo = (git: Repo["git"], message: string) => {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]).trim();
};

const makeErrorRepo = () => {
  const { repo, git } = makeRepo();
  writeFileSync(join(repo, "F.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["branch", "mainline"]);
  return { repo, git };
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

  it("does not flag a merge whose file is byte-identical to main's reordered file", () => {
    const { repo, git } = makeRepo();
    const write = (text: string) => writeFileSync(join(repo, "F.txt"), text);
    write(["alpha", "beta", "gamma", "delta", ""].join(String.fromCharCode(10)));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "base"]);
    const baseRef = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", "-b", "br"]);
    write(["alpha", "beta", "gamma-branch", "delta", ""].join(String.fromCharCode(10)));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "branch change"]);
    git(["checkout", "-q", "-b", "mainline", baseRef]);
    // Main moves the first two lines below the last two. The zero-context
    // deletion hunk still contains alpha/beta, which survive in the result;
    // a byte-identical main-side resolution must not be called a revert.
    write(["gamma", "delta", "alpha", "beta", ""].join(String.fromCharCode(10)));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "main reorder"]);
    const mainRef = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", "br"]);
    try {
      git(["merge", "mainline"]);
    } catch {
      git(["checkout", "--theirs", "F.txt"]);
      git(["add", "-A"]);
      git(["commit", "-q", "--no-edit"]);
    }
    expect(detect({ repo, base: baseRef, main: mainRef })).toEqual([]);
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
    const opts = {
      repo,
      base: baseRef,
      main: mainRef,
      allowlist: ["nested\\F.txt"],
    };
    expect(detect(opts)).toEqual([]);
    const reviewed = blobId(mainRef, "nested/F.txt", repo);
    expect(detect({ ...opts, pins: new Map([["nested/F.txt", reviewed]]) })).toEqual(
      [],
    );
    // Main moved past the reviewed blob: the stale exemption no longer hides it.
    expect(
      detect({ ...opts, pins: new Map([["nested/F.txt", "0".repeat(40)]]) }).map(
        v => v.file,
      ),
    ).toEqual(["nested/F.txt"]);
  }, 30000);

  it("ignores a historical merge revert already restored to main's blob at head", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchF: true,
      mainTouchF: true,
      resolveBranchSide: true,
      postMergeBranchF: "v2\n",
    });
    // The merge resolution dropped main's v2, but the final PR commit restored
    // the file byte-for-byte; head and main now share the same blob.
    expect(detect({ repo, base: baseRef, main: mainRef })).toEqual([]);
  }, 30000);

  it("still reports a historical merge revert kept at head", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchF: true,
      mainTouchF: true,
      resolveBranchSide: true,
      postMergeBranchF: "v1b + later edit\n",
    });
    const violations = detect({ repo, base: baseRef, main: mainRef });
    const f = violations.find(v => v.file === "F.txt");
    expect(f, "head still carries the reverted line").toBeTruthy();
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

  it("lets --allowlist=none disable the checked-in exceptions", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchNested: true,
      mainTouchNested: true,
      resolveBranchSide: true,
    });
    mkdirSync(join(repo, "script", "check"), { recursive: true });
    writeFileSync(
      join(repo, "script/check/merge-fidelity-allowlist.json"),
      JSON.stringify([{ file: "nested/F.txt", reason: "moved to a sibling" }]),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([
          `--cwd=${repo}`,
          `--base=${baseRef}`,
          `--main=${mainRef}`,
          "--allowlist=none",
        ]),
      );
      expect(code).toBe(1);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  }, 30000);
  it("uses the checked-in reviewed allowlist when no flag is given", () => {
    const { repo, baseRef, mainRef } = buildMergedRepo({
      branchTouchNested: true,
      mainTouchNested: true,
      resolveBranchSide: true,
    });
    mkdirSync(join(repo, "script", "check"), { recursive: true });
    writeFileSync(
      join(repo, "script/check/merge-fidelity-allowlist.json"),
      JSON.stringify([
        {
          file: "nested/F.txt",
          reason: "moved to a sibling",
          mainBlob: blobId(mainRef, "nested/F.txt", repo),
        },
      ]),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = main(
        parseArgs([`--cwd=${repo}`, `--base=${baseRef}`, `--main=${mainRef}`]),
      );
      expect(code).toBe(0);
    } finally {
      log.mockRestore();
      error.mockRestore();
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
        {
          file: "nested\\F.txt",
          reason: "intentional conflict resolution",
          mainBlob: blobId(mainRef, "nested/F.txt", repo),
        },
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

  it("fails a new allowlist entry that suppressed nothing", () => {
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
    const allowPath = join(repo, "allow.json");
    writeFileSync(
      allowPath,
      JSON.stringify([
        {
          file: "F.txt",
          reason: "reviewed conflict resolution",
          mainBlob: blobId(mainRef, "F.txt", repo),
        },
        { file: "G.txt", reason: "never needed" },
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
      expect(code).toBe(1);
      expect(error.mock.calls.flat().join(" ")).toContain("G.txt");
      expect(error.mock.calls.flat().join(" ")).toContain("must pin mainBlob");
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

  it("does not flag the #1500 role-aggregate deletion carried by a merge", () => {
    // Regression from #1500: main deleted buildRoleTables (27 lines) and the
    // merge result kept that deletion while adding the barrel import. The
    // deleted block's `const layout = ui.c.folderView;` / `};` also appear
    // elsewhere, which used to make removedLinesAbsent report a false revert.
    const patch = [
      "@@ -422,27 +417,0 @@ const sameStamp = (a, b) => a === b;",
      "-/** Build every role's table in ONE pass over the registry. */",
      "-const buildRoleTables = (ui) => {",
      "-  const layout = ui.c.folderView;",
      "-  const tables = new Map();",
      "-  for (const info of ui.c.layerRegistry.items) {",
      "-    let table = tables.get(info.role);",
      "-    table.total += 1;",
      "-  }",
      "-  return tables;",
      "-};",
      "-",
    ].join("\n");
    const result = [
      "import { buildRoleAggregates } from '#core/layer/index.js';",
      "const other = () => {",
      "  const layout = ui.c.folderView;",
      "  return layout;",
      "};",
      "const roleAggregates = (ui) => ({ tables: buildRoleAggregates(ui.c.orderView()) });",
      "class X {",
      "  method() {}",
      "};",
    ].join("\n");
    expect(patchPreservesMain(patch, result)).toBe(true);
  });

  it("keeps a generalized deletion-only hunk when its generic lines exist elsewhere", () => {
    // False positive from #1500: main deleted a 27-line helper whose block
    // contains `};`, `}` and `const layout = ui.c.folderView;`. Those lines
    // still exist elsewhere in the merge result (a different helper, the
    // class body), but the deleted BLOCK is gone — that is a faithful merge.
    const patch = [
      "@@ -1,5 +0,0 @@",
      "-const helper = () => {",
      "-  const layout = ui.c.folderView;",
      "-  return layout;",
      "-};",
      "-",
    ].join("\n");
    const result = [
      "const other = () => {",
      "  const layout = otherView;",
      "  return layout;",
      "};",
      "",
      "class X {",
      "  method() {}",
      "}",
    ].join("\n");
    expect(patchPreservesMain(patch, result)).toBe(true);
  });

  it("flags a real revert of the deleted block, even with generic lines", () => {
    // Negative control: the whole deleted block is back verbatim in the merge
    // result. Generic lines elsewhere are irrelevant — the contiguous match
    // must still catch the dropped main deletion.
    const patch = [
      "@@ -1,4 +0,0 @@",
      "-const helper = () => {",
      "-  const layout = ui.c.folderView;",
      "-  return layout;",
      "-};",
    ].join("\n");
    const result = [
      "const helper = () => {",
      "  const layout = ui.c.folderView;",
      "  return layout;",
      "};",
    ].join("\n");
    expect(patchPreservesMain(patch, result)).toBe(false);
  });

  it("keeps a deletion whose block was reformatted in the merge result", () => {
    // Branch-side formatting (indent / line endings) is not a revert: the
    // normalized block differs, so no contiguous match fires.
    const patch = ["@@ -1,2 +0,0 @@", "-const a = 1;", "-const b = 2;"].join("\n");
    expect(patchPreservesMain(patch, "const a=1;\nconst b  =  2;\n")).toBe(true);
  });

  it("flags a block restored with trailing comments or blank lines", () => {
    // A revert can be disguised by appending annotations or reformatting.
    // Normalizing comments/blanks must still catch it (review of #1510).
    const patch = [
      "@@ -1,4 +0,0 @@",
      "-const helper = () => {",
      "-  const layout = ui.c.folderView;",
      "-  return layout;",
      "-};",
    ].join("\n");
    const annotated = [
      "const helper = () => { // restored",
      "  const layout = ui.c.folderView; /* keep */",
      "  return layout;",
      "};",
    ].join("\n");
    const blankInserted = [
      "const helper = () => {",
      "",
      "  const layout = ui.c.folderView;",
      "  return layout;",
      "};",
    ].join("\n");
    expect(patchPreservesMain(patch, annotated)).toBe(false);
    expect(patchPreservesMain(patch, blankInserted)).toBe(false);
  });

  it("treats a pure-punctuation deletion as non-evidence", () => {
    // Coverage for the evidence.length === 0 arm: deleting only `};` / `}`
    // cannot be a revert — those lines exist in every file.
    const patch = "@@ -1,2 +0,0 @@\n-};\n-}\n";
    expect(patchPreservesMain(patch, "const x = 1;\n};\n")).toBe(true);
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
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "F.txt"), "aB\nb\nc\ndB\n");
    commitRepo(git, "branch edits first and last lines");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "aM\nb\nc\ndM\n");
    const mainRef = commitRepo(git, "main edits first and last lines");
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
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "keep\n");
    const mainRef = commitRepo(git, "main removes line");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "remove again\nkeep\n");
    commitRepo(git, "legal post-merge branch edit");
    expect(detect({ repo, main: mainRef, base })).toEqual([]);
  }, 30000);

  it("detects a newer main deletion missing from the PR head", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "remove\nkeep\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commitRepo(git, "main baseline");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "keep\n");
    const mainRef = commitRepo(git, "main removes line after merge");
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
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "v2\n");
    commitRepo(git, "main changes F to v2");
    git(["checkout", "-q", "br"]);
    git(["merge", "--no-commit", "mainline"]);
    git(["checkout", "HEAD", "--", "F.txt"]);
    git(["commit", "-q", "--no-edit"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "v3\n");
    const mainRef = commitRepo(git, "main changes F to v3");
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
    const base = commitRepo(git, "base");
    git(["branch", "mainline", base]);
    git(["checkout", "-q", "-b", "br", base]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "other", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commitRepo(git, "other changes H");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "other"]);
    expect(detect({ repo, main: "mainline", base })).toEqual([]);
  }, 30000);

  it("reports unrelated merge parents without a merge-base", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br", base]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    const mainRef = commitRepo(git, "branch changes G");
    git(["checkout", "-q", "--orphan", "other"]);
    git(["rm", "-rf", "."]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commitRepo(git, "unrelated root");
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
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "F.txt"), "v2\n");
    const mainRef = commitRepo(git, "main changes F");
    git(["merge", "-q", "br"]);
    expect(detect({ repo, main: mainRef })).toEqual([]);
  }, 30000);

  it("accepts a binary conflict resolved to main's blob", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2]));
    const base = commitRepo(git, "base binary");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2, 10]));
    commitRepo(git, "branch binary edit");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2, 20]));
    const mainRef = commitRepo(git, "main binary edit");
    git(["checkout", "-q", "br"]);
    try {
      git(["merge", "mainline"]);
      throw new Error("expected binary edits to conflict");
    } catch (error) {
      if (error instanceof Error && error.message.includes("expected binary")) {
        throw error;
      }
    }
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2, 20]));
    git(["add", "-A"]);
    git(["commit", "-q", "--no-edit"]);
    expect(detect({ repo, main: mainRef, base })).toEqual([]);
  }, 30000);

  it("accepts a newer main binary blob already carried by the PR head", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commitRepo(git, "base binary");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commitRepo(git, "main baseline");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2, 20]));
    const mainRef = commitRepo(git, "main advances binary blob");
    git(["checkout", "-q", "br"]);
    writeFileSync(join(repo, "B.bin"), Buffer.from([0, 1, 2, 20]));
    commitRepo(git, "branch carries same binary blob");
    expect(detect({ repo, main: mainRef })).toEqual([]);
  }, 30000);

  it("honors an allowlist for a newer main-only file", () => {
    const { repo, git } = makeRepo();
    writeFileSync(join(repo, "F.txt"), "v1\n");
    writeFileSync(join(repo, "G.txt"), "g1\n");
    const base = commitRepo(git, "base");
    git(["checkout", "-q", "-b", "br"]);
    writeFileSync(join(repo, "G.txt"), "g1b\n");
    commitRepo(git, "branch changes G");
    git(["checkout", "-q", "-b", "mainline", base]);
    writeFileSync(join(repo, "H.txt"), "h1\n");
    commitRepo(git, "main baseline");
    git(["checkout", "-q", "br"]);
    git(["merge", "-q", "mainline"]);
    git(["checkout", "-q", "mainline"]);
    writeFileSync(join(repo, "F.txt"), "v2\n");
    const mainRef = commitRepo(git, "main advances F");
    git(["checkout", "-q", "br"]);
    expect(detect({ repo, main: mainRef, allowlist: ["F.txt"] })).toEqual([]);
  }, 30000);

  it("records the allowlist entry that actually suppressed a violation", () => {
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
    const scan = scanMergeReverts({
      repo,
      base: baseRef,
      main: mainRef,
      allowlist: ["F.txt"],
    });
    if ("error" in scan) throw new Error(scan.error);
    expect(scan.violations).toEqual([]);
    expect([...scan.hits]).toEqual(["F.txt"]);
  }, 30000);

  it("reports allowlist entries that suppressed nothing", () => {
    expect(staleAllowlist(["F.txt", "G.txt"], new Set(["F.txt"]))).toEqual(["G.txt"]);
    expect(staleAllowlist([], new Set())).toEqual([]);
  });

  it("enforces only the entries this branch added", () => {
    const previous = new Set(["old.txt"]);
    expect(
      staleNewEntries(["old.txt", "new.txt"], previous, new Set(["new.txt"])),
    ).toEqual([]);
    expect(staleNewEntries(["old.txt", "new.txt"], previous, new Set())).toEqual([
      "new.txt",
    ]);
  });
});
describe("low-level git helpers", () => {
  it("normalizes Windows separators and a leading ./", () => {
    expect(normalizeRepoPath("./nested\\F.txt")).toBe("nested/F.txt");
  });

  it("returns empty fallbacks when git cannot resolve a revision or path", () => {
    const { repo } = makeErrorRepo();
    expect(filesChanged("missing", "HEAD", repo)).toBeNull();
    expect(diffSummary("missing", "HEAD", "F.txt", repo)).toBeNull();
    expect(parentsOf("missing", repo)).toEqual([]);
    expect(fileContent("missing", "F.txt", repo)).toBe("");
    expect(blobId("missing", "F.txt", repo)).toBeNull();
  });

  it("returns null when merge-tree cannot resolve its inputs", () => {
    const { repo } = makeErrorRepo();
    expect(mergeTreeOf("missing", "mainline", "HEAD", repo)).toBeNull();
  });

  it("reads file content and blob ids for valid revisions", () => {
    const { repo, git } = makeErrorRepo();
    expect(fileContent("HEAD", "F.txt", repo)).toBe("base\n");
    expect(blobId("HEAD", "F.txt", repo)).toBe(git(["rev-parse", "HEAD:F.txt"]).trim());
    expect(parentsOf("HEAD", repo)).toEqual([]);
  });
});

describe("checked-in merge-fidelity allowlist", () => {
  it("reads the same entries at a ref as the working tree", () => {
    const path = "script/check/merge-fidelity-allowlist.json";
    expect(allowlistAtRef("HEAD", path, process.cwd())).toEqual(
      loadAllowlist(path, process.cwd()),
    );
  });

  it("reads no entries for a path outside the repo or the repo root", () => {
    const { repo } = makeErrorRepo();
    expect(allowlistAtRef("HEAD", join(repo, "missing.json"), repo)).toEqual(new Set());
    // The repo root itself is not a file: the relative path is empty.
    expect(allowlistAtRef("HEAD", ".", repo)).toEqual(new Set());
    // Outside the repo: the relative path escapes with "..".
    expect(allowlistAtRef("HEAD", join(repo, "..", "outside.json"), repo)).toEqual(
      new Set(),
    );
  });

  it("reads no entries when the allowlist at that ref is not an array", () => {
    const { repo, git } = makeErrorRepo();
    writeFileSync(join(repo, "allow.json"), JSON.stringify({ file: "F.txt" }));
    git(["add", "allow.json"]);
    git(["commit", "-q", "-m", "object allowlist"]);
    expect(allowlistAtRef("HEAD", "allow.json", repo)).toEqual(new Set());
  });

  it("gives every entry a non-empty reason", () => {
    const entries = JSON.parse(
      readFileSync(resolve("script/check/merge-fidelity-allowlist.json"), "utf8"),
    );
    expect(Array.isArray(entries)).toBe(true);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        file: expect.any(String),
        reason: expect.any(String),
      });
      expect(entry.reason.trim()).not.toBe("");
    }
  });
});
describe("allowlist validation", () => {
  it("accepts an absent allowlist and normalizes a relative file", () => {
    const { repo } = makeErrorRepo();
    expect(loadAllowlist(null, repo)).toEqual(new Set());
    writeFileSync(
      join(repo, "allow.json"),
      JSON.stringify([{ file: ".\\nested\\F.txt", reason: "reviewed" }]),
    );
    expect(loadAllowlist("allow.json", repo)).toEqual(new Set(["nested/F.txt"]));
  });

  it("accepts an absolute allowlist path", () => {
    const { repo } = makeErrorRepo();
    const allowPath = join(repo, "allow.json");
    writeFileSync(allowPath, JSON.stringify([{ file: "F.txt", reason: "reviewed" }]));
    expect(loadAllowlist(allowPath, repo)).toEqual(new Set(["F.txt"]));
  });

  it("reads mainBlob pins and ignores entries without one", () => {
    const { repo } = makeErrorRepo();
    writeFileSync(
      join(repo, "allow.json"),
      JSON.stringify([
        { file: "F.txt", reason: "reviewed", mainBlob: "abc123" },
        { file: "G.txt", reason: "reviewed" },
      ]),
    );
    expect(loadAllowlistPins("allow.json", repo)).toEqual(
      new Map([["F.txt", "abc123"]]),
    );
    expect(loadAllowlistPins(null, repo)).toEqual(new Map());
  });

  it("rethrows a non-missing allowlist read error", () => {
    const { repo } = makeErrorRepo();
    mkdirSync(join(repo, "allow.json"));
    expect(() => loadAllowlist("allow.json", repo)).toThrow();
  });

  it("rejects a non-array document", () => {
    const { repo } = makeErrorRepo();
    writeFileSync(join(repo, "allow.json"), JSON.stringify({}));
    expect(() => loadAllowlist("allow.json", repo)).toThrow(
      "merge-fidelity allowlist must be a JSON array",
    );
  });

  it("requires a non-empty file and reason on every entry", () => {
    const { repo } = makeErrorRepo();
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
    const { repo } = makeErrorRepo();
    // A directory at the allowlist path makes readFileSync throw a non-ENOENT
    // error, which main must report instead of scanning with a partial list.
    mkdirSync(join(repo, "allow.json"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(parseArgs([`--cwd=${repo}`, "--allowlist=allow.json"]))).toBe(2);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("[merge-fidelity] cannot read allowlist:"),
      );
    } finally {
      error.mockRestore();
    }
  });

  it("warns but does not fail when the allowlist file is missing", () => {
    const { repo } = makeErrorRepo();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(loadAllowlist("missing.json", repo)).toEqual(new Set());
      expect(warn).toHaveBeenCalledWith(
        "[merge-fidelity] allowlist not found: missing.json; treating as empty",
      );
      main(parseArgs([`--cwd=${repo}`, "--allowlist=missing.json"]));
      expect(error.mock.calls.flat().join(" ")).not.toContain("cannot read allowlist");
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it("returns 2 when git cannot establish the global merge-base", () => {
    const { repo } = makeErrorRepo();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main(parseArgs([`--cwd=${repo}`, "--main=missing"]))).toBe(2);
      expect(error).toHaveBeenCalledWith(
        `[merge-fidelity] git merge-base failed for missing..HEAD in ${repo}`,
      );
    } finally {
      error.mockRestore();
    }
  });
});

describe("findMergeReverts defensive branches", () => {
  it("reports a missing global merge-base", () => {
    const { repo } = makeErrorRepo();
    expect(findMergeReverts({ repo, main: "missing" })).toEqual({
      error: "git merge-base failed for missing..HEAD",
    });
  });

  it("reports an invalid merge-list base", () => {
    const { repo } = makeErrorRepo();
    expect(findMergeReverts({ repo, main: "mainline", base: "missing" })).toEqual({
      error: "git rev-list --merges failed for missing..HEAD",
    });
  });

  it("returns no violations when the branch has no merge commits", () => {
    const { repo } = makeErrorRepo();
    expect(findMergeReverts({ repo, main: "mainline" })).toEqual([]);
  });
});
