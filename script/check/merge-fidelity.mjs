#!/usr/bin/env node
// script/check/merge-fidelity — a branch's merge of main must not silently revert main's changes
/**
 * Guard the merge-fidelity invariant behind #1444: for every merge of main,
 * compare the merge result with main at that merge's pre-merge base, then apply
 * the PR-head diff against current main. A reviewed allowlist may explain an
 * intentional difference.
 *
 * Usage: node script/check/merge-fidelity.mjs [--main=<ref>] [--base=<ref>]
 *        [--cwd=<root>] [--allowlist=<json>]
 *
 * --base is an optional override; by default the guard computes
 * merge-base(main, HEAD). --allowlist points to a JSON array of
 * { file, reason } entries. Reasons are required so an exception is reviewable.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAIN = "origin/main";

const git = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

const tryGit = (args, cwd) => {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
};

const normalizeRepoPath = value => value.replaceAll("\\", "/").replace(/^\.\//, "");

const allowlistSet = allowlist => {
  if (allowlist instanceof Set) {
    return new Set([...allowlist].map(normalizeRepoPath));
  }
  return new Set((allowlist || []).map(normalizeRepoPath));
};

const loadAllowlist = (allowlistPath, repo) => {
  if (!allowlistPath) return new Set();
  const resolved = path.isAbsolute(allowlistPath)
    ? allowlistPath
    : path.resolve(repo, allowlistPath);
  const parsed = JSON.parse(readFileSync(resolved, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error("merge-fidelity allowlist must be a JSON array");
  }
  const files = new Set();
  for (const entry of parsed) {
    if (
      !entry ||
      typeof entry.file !== "string" ||
      entry.file.trim() === "" ||
      typeof entry.reason !== "string" ||
      entry.reason.trim() === ""
    ) {
      throw new Error("each merge-fidelity allowlist entry needs { file, reason }");
    }
    files.add(normalizeRepoPath(entry.file));
  }
  return files;
};

// Git emits NUL-delimited paths with -z, so spaces and Windows separators are
// data rather than delimiters. Git itself always reports repository paths with
// forward slashes; normalizeRepoPath also accepts allowlists authored with \.
const filesChanged = (a, b, repo) => {
  const out = tryGit(["diff", "--name-only", "-z", "--no-renames", a, b], repo);
  if (out === null) return null;
  return new Set(out.split("\0").filter(Boolean));
};

const diffSummary = (main, head, file, repo) =>
  tryGit(["diff", "--numstat", "--no-renames", `${main}..${head}`, "--", file], repo);

const parentsOf = (rev, repo) => {
  const out = tryGit(["rev-list", "--parents", "-n", "1", rev], repo);
  if (out === null) return [];
  return out.trim().split(/\s+/).slice(1);
};

const isAncestor = (ancestor, descendant, repo) =>
  tryGit(["merge-base", "--is-ancestor", ancestor, descendant], repo) !== null;

const mergeBaseOf = (a, b, repo) => tryGit(["merge-base", a, b], repo);

/**
 * Find files a merge of main dropped, plus files that still differ between
 * current main and the PR head.
 *
 * @param {{ repo: string, base?: string | null, main?: string, branch?: string, allowlist?: string[] | Set<string> }} options
 * @returns {Array<{ commit: string, file: string, summary: string, kind: string }> | { error: string }}
 */
const findMergeReverts = ({
  repo,
  base = null,
  main = DEFAULT_MAIN,
  branch = "HEAD",
  allowlist = [],
}) => {
  const globalBase = mergeBaseOf(main, branch, repo);
  if (globalBase === null) {
    return { error: `git merge-base failed for ${main}..${branch}` };
  }
  const baseRef = base || globalBase.trim();
  const mergesText = tryGit(["rev-list", "--merges", `${baseRef}..${branch}`], repo);
  if (mergesText === null) {
    return { error: `git rev-list --merges failed for ${baseRef}..${branch}` };
  }
  const merges = mergesText.split("\n").filter(Boolean);
  if (merges.length === 0) return [];

  const allowed = allowlistSet(allowlist);
  const violations = [];
  const seen = new Set();
  const combinedAtMain = new Map();
  const addViolation = (file, commit, summary, kind) => {
    if (seen.has(file)) return;
    seen.add(file);
    violations.push({ commit, file, summary, kind });
  };

  for (const merge of merges) {
    const parents = parentsOf(merge, repo);
    if (parents.length < 2) continue;
    let branchParent = parents[0];
    let mainParent = parents[1];
    if (!isAncestor(mainParent, main, repo)) {
      if (!isAncestor(branchParent, main, repo)) continue;
      [branchParent, mainParent] = [mainParent, branchParent];
    }
    const preMergeBase = mergeBaseOf(branchParent, mainParent, repo);
    if (preMergeBase === null) {
      return {
        error: `git merge-base failed for parents of ${merge}`,
      };
    }
    const changedBeforeMerge = filesChanged(preMergeBase.trim(), mainParent, repo);
    const changedOnBranch = filesChanged(preMergeBase.trim(), branchParent, repo);
    if (changedBeforeMerge === null || changedOnBranch === null) {
      return {
        error: `git diff --name-only failed for parents of ${merge}`,
      };
    }
    for (const file of changedBeforeMerge) {
      if (allowed.has(normalizeRepoPath(file))) continue;
      const summary = diffSummary(mainParent, merge, file, repo);
      if (summary === null) {
        return {
          error: `git diff --numstat failed for ${mainParent}..${merge} -- ${file}`,
        };
      }
      const firstLine = summary.trim().split("\n")[0];
      if (!firstLine) continue;
      if (changedOnBranch.has(file)) {
        const branchSummary = diffSummary(branchParent, merge, file, repo);
        if (branchSummary === null) {
          return {
            error: `git diff --numstat failed for ${branchParent}..${merge} -- ${file}`,
          };
        }
        // A result different from both parents is a combined resolution, not
        // a branch-side revert. Only an exact branch-parent result drops main.
        if (branchSummary.trim()) {
          combinedAtMain.set(file, mainParent);
          continue;
        }
      }
      addViolation(file, merge, firstLine, "merge-result");
    }
  }

  const changedOnMain = filesChanged(baseRef, main, repo);
  if (changedOnMain === null) {
    return { error: `git diff --name-only failed for ${baseRef}..${main}` };
  }
  for (const file of changedOnMain) {
    if (seen.has(file) || allowed.has(normalizeRepoPath(file))) continue;
    const combinedMain = combinedAtMain.get(file);
    if (combinedMain !== undefined) {
      const laterMain = diffSummary(combinedMain, main, file, repo);
      if (laterMain === null) {
        return {
          error: `git diff --numstat failed for ${combinedMain}..${main} -- ${file}`,
        };
      }
      if (!laterMain.trim()) continue;
    }
    const summary = diffSummary(main, branch, file, repo);
    if (summary === null) {
      return {
        error: `git diff --numstat failed for ${main}..${branch} -- ${file}`,
      };
    }
    const firstLine = summary.trim().split("\n")[0];
    if (firstLine) addViolation(file, merges[0], firstLine, "head-diff");
  }
  return violations;
};

const parseArgs = argv => {
  const opts = {
    base: null,
    main: DEFAULT_MAIN,
    cwd: process.cwd(),
    allowlist: null,
    help: false,
  };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg.startsWith("--base=")) {
      opts.base = arg.slice(7);
    } else if (arg.startsWith("--main=")) {
      opts.main = arg.slice(7);
    } else if (arg.startsWith("--cwd=")) {
      opts.cwd = arg.slice(6);
    } else if (arg.startsWith("--allowlist=")) {
      opts.allowlist = arg.slice(12);
    } else {
      console.error(`[merge-fidelity] unknown arg: ${arg}`);
    }
  }
  return opts;
};

const printHelp = () => {
  console.log(
    [
      "merge-fidelity - a branch's merge of main must not silently revert main's changes.",
      "",
      "Usage: node script/check/merge-fidelity.mjs [options]",
      "",
      "  --base=<ref>       optional merge-base override (default: merge-base(main, HEAD))",
      "  --main=<ref>       main branch ref (default origin/main)",
      "  --cwd=<root>       repo root (default cwd)",
      "  --allowlist=<json> reviewed [{ file, reason }] exceptions",
    ].join("\n"),
  );
};

const main = (opts = parseArgs(process.argv.slice(2))) => {
  if (opts.help) {
    printHelp();
    return 0;
  }
  let allowlist;
  try {
    allowlist = loadAllowlist(opts.allowlist, opts.cwd);
  } catch (error) {
    console.error(`[merge-fidelity] cannot read allowlist: ${error.message}`);
    return 2;
  }
  const violations = findMergeReverts({
    repo: opts.cwd,
    base: opts.base,
    main: opts.main,
    allowlist,
  });
  if (violations.error) {
    console.error(`[merge-fidelity] ${violations.error} in ${opts.cwd}`);
    return 2;
  }
  if (violations.length === 0) {
    console.log(
      "[merge-fidelity] OK: every merge of main carries main's changes forward",
    );
    return 0;
  }
  for (const violation of violations) {
    console.log(
      `[merge-fidelity] ${violation.commit} ${violation.file}: ${violation.summary}`,
    );
  }
  console.error(
    `[merge-fidelity] FAIL: ${
      violations.length
    } file(s) differ from main after a merge; ` +
      `restore main's version or add a reviewed { file, reason } allowlist entry`,
  );
  return 1;
};

const runCli = (argv, entry, selfUrl = fileURLToPath(import.meta.url)) => {
  if (entry !== undefined && path.resolve(entry) === selfUrl) {
    process.exitCode = main(parseArgs(argv));
  }
};

runCli(process.argv.slice(2), process.argv[1]);

export {
  diffSummary,
  filesChanged,
  findMergeReverts,
  loadAllowlist,
  main,
  normalizeRepoPath,
  parseArgs,
  printHelp,
  runCli,
};
