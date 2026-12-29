// test/js/script/check/merge-fidelity.base.test.ts — the `--base` omission path
// of main(). A split aspect file so merge-fidelity.test.ts stays under the
// test-size ceiling. The fixture below is the resolveBranchSide revert from the
// main file: the branch keeps F, main changes it, and the merge drops main's
// version — a merge-fidelity violation.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main, parseMergeFidelityArgs } from "#script/check/merge-fidelity.mjs";

const git = (args: string[], repo: string) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim();

const makeRevertRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-base-"));
  git(["init", "-q"], repo);
  git(["config", "user.email", "t@t"], repo);
  git(["config", "user.name", "t"], repo);
  writeFileSync(join(repo, "F.txt"), "v1\n");
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "base"], repo);
  const baseRef = git(["rev-parse", "HEAD"], repo);
  git(["checkout", "-q", "-b", "br"], repo);
  writeFileSync(join(repo, "F.txt"), "v1b\n");
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "branch change"], repo);
  git(["checkout", "-q", "-b", "mainline", baseRef], repo);
  writeFileSync(join(repo, "F.txt"), "v2\n");
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "main change"], repo);
  const mainRef = git(["rev-parse", "HEAD"], repo);
  git(["checkout", "-q", "br"], repo);
  try {
    git(["merge", "mainline"], repo);
  } catch {
    git(["checkout", "--ours", "."], repo);
    git(["add", "-A"], repo);
    git(["commit", "-q", "--no-edit"], repo);
  }
  return { repo, mainRef };
};

describe("merge-fidelity main — base derivation", () => {
  it("derives the base from the merge-base when --base is omitted", () => {
    // The second target of `options.base || mergeBaseOf(...)` in main(): a
    // call without --base falls back to git merge-base and still detects the
    // revert (the branch dropped main's F change).
    const { repo, mainRef } = makeRevertRepo();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = main(parseMergeFidelityArgs([`--cwd=${repo}`, `--main=${mainRef}`]));
      expect(code).toBe(1);
    } finally {
      log.mockRestore();
    }
  }, 30000);
});
