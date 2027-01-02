#!/usr/bin/env node
// script/check/merge-fidelity — a branch's merge of main must not silently revert main's changes
/**
 * Guard the merge-fidelity invariant behind #1444: for every merge of main,
 * verify that each hunk main added since the merge-base is still present in
 * the merge result. The final head check only considers main changes made
 * after the latest merged main parent, so later PR edits are not mistaken for
 * reverts. A reviewed allowlist may explain an intentional difference.
 *
 * Usage: node script/check/merge-fidelity.mjs [--main=<ref>] [--base=<ref>]
 *        [--cwd=<root>] [--allowlist=<json>]
 *
 * --base is an optional override; by default the guard computes
 * merge-base(main, HEAD). --allowlist points to a JSON array of
 * { file, reason, mainBlob? } entries. Reasons are required so an exception is
 * reviewable. Entries ADDED by the branch (relative to the merge-base) must
 * suppress a real violation AND pin mainBlob - the main-side blob the reviewer
 * saw - so a later main hunk in the same file resurfaces instead of being
 * silently exempted by the old entry. An entry that suppresses nothing is a
 * silent permanent exemption and fails the check. Every entry - inherited
 * ones included - must carry mainBlob; a main-side change to a pinned file
 * makes the old exception stop applying so the new hunk is reported.
 * With no --allowlist flag this repo uses the checked-in reviewed exceptions
 * in script/check/merge-fidelity-allowlist.json; --allowlist=none disables them.
 */
import { parseArgs as parseCliArgs, runCli } from "../arg-parser.mjs";
import { repoRoot, toPosixPath } from "../build/build-path.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_MAIN = "origin/main";

const git = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

const tryGitOrNull = (args, cwd) => {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
};

const mergeTreeOfOrNull = (base, main, branch, repo) => {
  const args = ["merge-tree", "--write-tree", `--merge-base=${base}`, main, branch];
  try {
    return git(args, repo).split("\n")[0].trim();
  } catch (error) {
    if (error.status === 1 && typeof error.stdout === "string") {
      return error.stdout.split("\n")[0].trim();
    }
    return null;
  }
};

const normalizeRepoPath = value => toPosixPath(value).replace(/^\.\//, "");

const DEFAULT_ALLOWLIST_FILE = "script/check/merge-fidelity-allowlist.json";

/** Validated allowlist entries at a path (the checked-in file by default). */
const loadAllowlistPinsEntries = (allowlistPath, repo) => {
  if (!allowlistPath) {
    const checkedIn = path.resolve(repo, DEFAULT_ALLOWLIST_FILE);
    return existsSync(checkedIn) ? loadAllowlistPinsEntries(checkedIn, repo) : [];
  }
  if (allowlistPath === "none") return [];
  const resolved = path.isAbsolute(allowlistPath)
    ? allowlistPath
    : path.resolve(repo, allowlistPath);
  let document;
  try {
    document = readFileSync(resolved, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      console.warn(
        `[merge-fidelity] allowlist not found: ${allowlistPath}; treating as empty`,
      );
      return [];
    }
    throw error;
  }
  const parsed = JSON.parse(document);
  if (!Array.isArray(parsed)) {
    throw new Error("merge-fidelity allowlist must be a JSON array");
  }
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
    if (
      entry.mainBlob !== undefined &&
      entry.mainBlob !== null &&
      typeof entry.mainBlob !== "string"
    ) {
      throw new Error("merge-fidelity allowlist mainBlob must be a string");
    }
  }
  return parsed;
};

/** The allowlist as one map: normalized file -> the set of mainBlob pins
 *  recorded for it.
 *
 *  One accessor for the two facts the scan needs (which files are excused and
 *  which main content each excuse covers); building two collections from the
 *  same entries let them disagree. The pins one was a `Map` keyed by file, so a
 *  second entry for a file silently replaced the first: an exemption a reviewer
 *  had approved stopped applying, with nothing in the output saying so. The
 *  checked-in allowlist is append-only history, so several reviewed pins per
 *  file are normal, and every one of them is honored.
 *
 *  An entry excuses only the main content the reviewer saw: a later main change
 *  to that file resurfaces the violation instead of inheriting the old
 *  exemption forever.
 *
 *  An empty set means the entry exists without a pin (reported as unpinned). */
const loadAllowlistPins = (allowlistPath, repo) => {
  const allowlist = new Map();
  for (const entry of loadAllowlistPinsEntries(allowlistPath, repo)) {
    const file = normalizeRepoPath(entry.file);
    const pins = allowlist.get(file) ?? new Set();
    // null is a real pin: the file is absent at main, so only an absent file
    // still matches it (blobId returns null there too).
    if (
      entry.mainBlob === null ||
      (typeof entry.mainBlob === "string" && entry.mainBlob !== "")
    ) {
      pins.add(entry.mainBlob);
    }
    allowlist.set(file, pins);
  }
  return allowlist;
};

/** Whether `file`'s recorded pins excuse the main content `mainBlob`. A file
 *  that is not in the allowlist is never excused; an entry with no pin is
 *  excused by name, because the caller reports that as an unpinned entry. */
const isExcusedByPin = (allowlist, file, mainBlob) => {
  const pins = allowlist.get(normalizeRepoPath(file));
  if (!pins) return false;
  return pins.size === 0 || pins.has(mainBlob);
};

// Git emits NUL-delimited paths with -z, so spaces and Windows separators are
// data rather than delimiters. Git itself always reports repository paths with
// forward slashes; normalizeRepoPath also accepts allowlists authored with \.
const filesChangedOrNull = (a, b, repo) => {
  const out = tryGitOrNull(["diff", "--name-only", "-z", "--no-renames", a, b], repo);
  if (out === null) return null;
  return new Set(out.split("\0").filter(Boolean));
};

const diffSummary = (main, head, file, repo) =>
  tryGitOrNull(
    ["diff", "--numstat", "--no-renames", `${main}..${head}`, "--", file],
    repo,
  );

const fileContent = (rev, file, repo) =>
  tryGitOrNull(["show", `${rev}:${file}`], repo) ?? "";

const blobId = (rev, file, repo) =>
  tryGitOrNull(["rev-parse", "--verify", `${rev}:${file}`], repo)?.trim() ?? null;

const parentsOf = (rev, repo) => {
  const out = tryGitOrNull(["rev-list", "--parents", "-n", "1", rev], repo);
  if (out === null) return [];
  return out.trim().split(/\s+/).slice(1);
};

const isAncestor = (ancestor, descendant, repo) =>
  tryGitOrNull(["merge-base", "--is-ancestor", ancestor, descendant], repo) !== null;

const mergeBaseOf = (a, b, repo) => tryGitOrNull(["merge-base", a, b], repo);

const patchHunks = patch => {
  const hunks = [];
  let current = null;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@ ")) {
      current = { added: [], removed: [] };
      hunks.push(current);
    } else if (current && line.startsWith("+") && !line.startsWith("+++")) {
      current.added.push(line.slice(1));
    } else if (current && line.startsWith("-") && !line.startsWith("---")) {
      current.removed.push(line.slice(1));
    }
  }
  return hunks;
};

const areAddedLinesPreserved = (added, resultLines) => {
  const needles = added.map(line => line.trim()).filter(Boolean);
  let cursor = 0;
  for (const needle of needles) {
    while (cursor < resultLines.length && !resultLines[cursor].includes(needle)) {
      cursor += 1;
    }
    if (cursor === resultLines.length) return false;
    cursor += 1;
  }
  return true;
};

/** Strip a trailing line comment (`// ...` / `/* ... *\/`) and trim.
 *  A reverted line can be restored with an appended annotation; that must not
 *  hide the revert from the contiguous-block match. */
const normalizeLine = line =>
  line
    .trim()
    .replace(/\s+\/\/.*$/, "")
    .replace(/\s*\/\*[\s\S]*?\*\/\s*$/, "")
    .trim();

/** A line carries evidence only if it has a letter or digit: blank lines and
 *  punctuation-only lines (`};`, `}`, `{`, `);`) occur in every file. */
const hasCode = line => /[\p{L}\p{N}]/u.test(line);

/**
 * A deletion-only hunk is preserved when its REMOVED BLOCK is no longer
 * recognizable in the merge result. Individual lines anywhere in the file
 * produced false positives: a deleted block containing `};` or
 * `const layout = ...` was reported as reverted because those lines also
 * exist elsewhere. Normalize both sides (trim, drop comments, blanks and
 * punctuation-only lines), then look for a CONTIGUOUS run of at least two
 * substantive lines from the block in the result.
 *
 * Known limits (deliberately conservative, documented rather than hidden):
 *  - a one-line deletion still uses a substring test, so an identically named
 *    line elsewhere can false-positive;
 *  - restoring only part of a multi-line block is allowed when fewer than two
 *    substantive lines reappear contiguously (single-line / partial restores
 *    are treated as ordinary edits, not reverts);
 *  - non-substantive lines (blank, punctuation-only, trailing comments) are
 *    ignored, so a block restored purely with such lines is not detected.
 * This guard recognizes normalized contiguous block re-introduction; it is
 * not a symbolic-equality proof of every deleted line.
 */
const areRemovedLinesAbsent = (removed, resultLines) => {
  const normalizedResult = resultLines.map(normalizeLine);
  const block = removed.map(normalizeLine);
  const substantive = block
    .map((line, i) => (hasCode(line) ? i : -1))
    .filter(i => i >= 0);
  if (substantive.length === 0) return true; // pure punctuation / comment deletion
  if (substantive.length === 1) {
    const needle = block[substantive[0]];
    return !normalizedResult.some(line => line.includes(needle));
  }
  // Require >=2 consecutive SUBSTANTIVE block lines to reappear in order in
  // the result; blank / punctuation / comment lines between them are ignored
  // on either side. This tolerates a restored line carrying an annotation or
  // a blank line inserted by a reformat while still catching a real revert.
  for (let a = 0; a < substantive.length - 1; a += 1) {
    const first = substantive[a];
    const pair = [block[first], block[substantive[a + 1]]];
    let cursor = 0;
    for (let i = 0; i < normalizedResult.length; i += 1) {
      if (normalizeLine(normalizedResult[i]) === pair[0]) {
        cursor = i + 1;
        break;
      }
    }
    if (cursor === 0) continue;
    while (
      cursor < normalizedResult.length &&
      !hasCode(normalizeLine(normalizedResult[cursor]))
    ) {
      cursor += 1;
    }
    if (
      cursor < normalizedResult.length &&
      normalizeLine(normalizedResult[cursor]) === pair[1]
    ) {
      return false;
    }
  }
  return true;
};

// A zero-context patch describes main's actual content changes. Added lines
// may gain a branch-side prefix or suffix in a combined resolution, so match
// them in order as substrings. Deletion-only hunks are preserved when their
// removed lines are absent. This is deliberately hunk-level: a file-level diff
// cannot distinguish a dropped main hunk from a later, legitimate PR edit.
const patchPreservesMainOrNull = (patch, resultContent) => {
  const hunks = patchHunks(patch);
  if (hunks.length === 0) return null;
  const resultLines = resultContent.split(/\r?\n/);
  const added = hunks.flatMap(hunk => hunk.added);
  if (added.length > 0 && !areAddedLinesPreserved(added, resultLines)) return false;
  return hunks
    .filter(hunk => hunk.added.length === 0)
    .every(hunk => areRemovedLinesAbsent(hunk.removed, resultLines));
};

const mainPatch = (base, main, file, repo) =>
  tryGitOrNull(
    ["diff", "--unified=0", "--no-color", "--no-ext-diff", base, main, "--", file],
    repo,
  );

/**
 * Find main hunks dropped by a merge, plus newer main hunks missing at the PR
 * head. File-level differences alone are not violations: the PR may legally
 * edit a file after carrying main's change forward.
 *
 * Every allowlist entry that suppresses a violation is recorded in `hits`,
 * so a caller can tell a live exception from a silent permanent exemption.
 *
 * @param {{ repo: string, base?: string | null, main?: string, branch?: string, allowlist?: string[] | Set<string> }} options
 * @returns {{ violations: Array<{ commit: string, file: string, summary: string, kind: string }>, hits: Set<string> } | { error: string }}
 */
const scanMergeReverts = ({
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
  const mergesText = tryGitOrNull(
    ["rev-list", "--merges", `${baseRef}..${branch}`],
    repo,
  );
  if (mergesText === null) {
    return { error: `git rev-list --merges failed for ${baseRef}..${branch}` };
  }
  const merges = mergesText.split("\n").filter(Boolean);
  // The internal representation is Map<file, Set<pin>>; a bare list of files
  // (legacy shape, excused by name with no pin) is normalized to it here.
  const allowlistPins =
    allowlist instanceof Map
      ? allowlist
      : new Map(
          [...new Set([...allowlist].map(normalizeRepoPath))].map(file => [
            file,
            new Set(),
          ]),
        );
  const violations = [];
  const hits = new Set();
  if (merges.length === 0) return { violations, hits };
  const seen = new Set();
  let latestMainParent = null;
  const addViolation = (file, commit, summary, kind) => {
    // Record the hit before dropping the violation: a reviewed exception that
    // suppresses nothing is a silent permanent exemption (see
    // staleAllowlist), so the scan must report which entries did real work.
    const key = normalizeRepoPath(file);
    // A pinned entry excuses only the main content the reviewer saw. Once main
    // moves that file again, the old exemption is stale and the hunk is
    // reported instead of silently suppressed.
    if (isExcusedByPin(allowlistPins, key, blobId(main, file, repo))) {
      hits.add(key);
      return;
    }
    if (seen.has(file)) return;
    seen.add(file);
    violations.push({ commit, file, summary, kind });
  };

  for (const merge of merges) {
    const parents = parentsOf(merge, repo);
    /* v8 ignore next -- rev-list --merges always returns at least two parents */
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
    const baseAtMerge = preMergeBase.trim();
    const autoTree = mergeTreeOfOrNull(baseAtMerge, mainParent, branchParent, repo);
    /* v8 ignore next 3 -- parent refs were resolved above; defensive git failure */
    if (autoTree === null) {
      return { error: `git merge-tree failed for parents of ${merge}` };
    }
    if (latestMainParent === null || isAncestor(latestMainParent, mainParent, repo)) {
      latestMainParent = mainParent;
    }
    const changedBeforeMerge = filesChangedOrNull(baseAtMerge, mainParent, repo);
    /* v8 ignore next 5 -- valid parent refs make this diff failure unreachable */
    if (changedBeforeMerge === null) {
      return {
        error: `git diff --name-only failed for parents of ${merge}`,
      };
    }
    for (const file of changedBeforeMerge) {
      // A merge may have dropped a main hunk that a later branch commit has
      // already restored. When the PR head and current main carry the exact
      // same blob, no main content is missing and the historical revert is a
      // false positive. A file deleted at head (null blob) stays a violation:
      // identical content is the only safe proof that nothing was lost.
      const mainBlob = blobId(main, file, repo);
      const headBlob = blobId(branch, file, repo);
      if (mainBlob !== null && mainBlob === headBlob) continue;
      const resultContent = fileContent(merge, file, repo);
      if (resultContent === fileContent(autoTree, file, repo)) continue;
      const patch = mainPatch(baseAtMerge, mainParent, file, repo);
      /* v8 ignore next 5 -- file came from a successful diff of the same refs */
      if (patch === null) {
        return {
          error: `git diff --unified=0 failed for ${baseAtMerge}..${mainParent} -- ${file}`,
        };
      }
      // A merge result byte-identical to main parent carries every main
      // hunk by definition, including split/reorder diffs whose deletion
      // hunks still contain lines that survive in main replacement file.
      const sameBlob = blobId(mainParent, file, repo) === blobId(merge, file, repo);
      if (sameBlob) continue;
      const preserved = patchPreservesMainOrNull(patch, resultContent);
      if (preserved === true) continue;
      const summary = diffSummary(baseAtMerge, mainParent, file, repo);
      /* v8 ignore next 5 -- valid refs and path make this numstat failure unreachable */
      if (summary === null) {
        return {
          error: `git diff --numstat failed for ${baseAtMerge}..${mainParent} -- ${file}`,
        };
      }
      const firstLine = summary.trim().split("\n")[0];
      /* v8 ignore next -- numstat for a changed file always has a first line */
      if (firstLine) addViolation(file, merge, firstLine, "merge-result");
    }
  }

  if (latestMainParent === null) return { violations, hits };
  const changedOnMain = filesChangedOrNull(latestMainParent, main, repo);
  /* v8 ignore next 3 -- both refs were resolved; defensive git failure */
  if (changedOnMain === null) {
    return { error: `git diff --name-only failed for ${latestMainParent}..${main}` };
  }
  for (const file of changedOnMain) {
    if (seen.has(file)) continue;
    const patch = mainPatch(latestMainParent, main, file, repo);
    /* v8 ignore next 5 -- file came from a successful diff of the same refs */
    if (patch === null) {
      return {
        error: `git diff --unified=0 failed for ${latestMainParent}..${main} -- ${file}`,
      };
    }
    const preserved = patchPreservesMainOrNull(patch, fileContent(branch, file, repo));
    const sameBlob =
      preserved === null && blobId(main, file, repo) === blobId(branch, file, repo);
    if (preserved === true || sameBlob) continue;
    const summary = diffSummary(latestMainParent, main, file, repo);
    /* v8 ignore next 5 -- valid refs and path make this numstat failure unreachable */
    if (summary === null) {
      return {
        error: `git diff --numstat failed for ${latestMainParent}..${main} -- ${file}`,
      };
    }
    const firstLine = summary.trim().split("\n")[0];
    /* v8 ignore next -- numstat for a changed file always has a first line */
    if (firstLine) addViolation(file, latestMainParent, firstLine, "head-diff");
  }
  return { violations, hits };
};

/** The violations only, for callers that do not inspect allowlist hits. */
const findMergeReverts = options => {
  const result = scanMergeReverts(options);
  return "error" in result ? result : result.violations;
};

/** Allowlist entries that suppressed no violation in a scan: either the file
 *  no longer diverges from main, or the entry never needed to exist. Reported
 *  so a permanent exemption cannot hide a future revert unnoticed. */
const staleAllowlist = (allowlist, hits) =>
  [...allowlist.keys()].filter(file => !hits.has(file)).sort();

/** Entries this branch ADDED since `previous` and that suppressed nothing in
 *  the scan. Only new entries are enforced: the checked-in allowlist is
 *  append-only, so an entry from an already-merged PR is never hit again and a
 *  global check would fail every branch forever. */
const staleNewEntries = (allowlist, previous, hits) =>
  staleAllowlist(
    new Map(
      [...allowlist.keys()]
        .filter(file => !previous.has(file))
        .map(file => [file, new Set()]),
    ),
    hits,
  );

/** The allowlist files at `ref`, or an empty set when the path has no history
 *  there (a brand-new allowlist: every entry counts as new). */
const allowlistAtRef = (ref, allowlistPath, repo) => {
  const resolved = path.isAbsolute(allowlistPath)
    ? allowlistPath
    : path.resolve(repo, allowlistPath);
  const rel = path.relative(repo, resolved).split(path.sep).join("/");
  if (rel === "" || rel.startsWith("..")) return new Set();
  const document = tryGitOrNull(["show", `${ref}:${rel}`], repo);
  if (document === null) return new Set();
  const parsed = JSON.parse(document);
  if (!Array.isArray(parsed)) return new Set();
  return new Set(
    parsed
      .filter(entry => entry && typeof entry.file === "string")
      .map(entry => normalizeRepoPath(entry.file)),
  );
};

const CLI_SPEC = {
  base: { type: "string", desc: "Base ref (defaults to the merge-base)" },
  main: { type: "string", default: DEFAULT_MAIN, desc: "Main ref" },
  cwd: { type: "string", default: repoRoot(import.meta.url), desc: "Repository root" },
  allowlist: { type: "string", desc: "Merge-fidelity allowlist document" },
};

/** The shared parser owns the grammar; an unknown argument stays a warning
 *  (never an exit), as this check is advisory about a merge, not the gate. */
const parseMergeFidelityArgs = argv => {
  const parsed = parseCliArgs(argv, CLI_SPEC);
  for (const error of parsed.errors) {
    // Keep the historical wording: this advisory check's callers/tests match it.
    const unknown = /^Unknown (?:flag|argument): (.+)$/.exec(error);
    console.error(`[merge-fidelity] ${unknown ? `unknown arg: ${unknown[1]}` : error}`);
  }
  return {
    base: parsed.base || null,
    main: parsed.main,
    cwd: parsed.cwd,
    allowlist: parsed.allowlist || null,
    help: parsed.help,
  };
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
      "  --allowlist=<json> reviewed [{ file, reason, mainBlob }] exceptions",
    ].join("\n"),
  );
};

const main = (options = parseMergeFidelityArgs(process.argv.slice(2))) => {
  if (options.help) {
    printHelp();
    return 0;
  }
  let allowlist;
  try {
    allowlist = loadAllowlistPins(options.allowlist, options.cwd);
  } catch (error) {
    console.error(`[merge-fidelity] cannot read allowlist: ${error.message}`);
    return 2;
  }
  const scan = scanMergeReverts({
    repo: options.cwd,
    base: options.base,
    main: options.main,
    allowlist,
  });
  if (scan.error) {
    console.error(`[merge-fidelity] ${scan.error} in ${options.cwd}`);
    return 2;
  }
  // Only entries this branch added are enforced: an entry from an already
  // merged PR can never suppress anything again (the merge-base moved past
  // it), so a global check would fail every branch forever.
  const baseRef =
    options.base || mergeBaseOf(options.main, "HEAD", options.cwd)?.trim();
  const previous =
    baseRef && options.allowlist !== "none"
      ? allowlistAtRef(
          baseRef,
          options.allowlist || DEFAULT_ALLOWLIST_FILE,
          options.cwd,
        )
      : new Set();
  const stale = staleNewEntries(allowlist, previous, scan.hits);
  // Every entry must pin the main content it excuses, inherited entries
  // included: an unpinned whole-file exemption would suppress every future
  // hunk in that file, which is the defect this guards.
  const unpinned = [...allowlist]
    .filter(([, pins]) => pins.size === 0)
    .map(([file]) => file);
  if (scan.violations.length === 0 && stale.length === 0 && unpinned.length === 0) {
    console.log(
      "[merge-fidelity] OK: every merge of main carries main's changes forward",
    );
    return 0;
  }
  for (const violation of scan.violations) {
    console.log(
      `[merge-fidelity] ${violation.commit} ${violation.file}: ${violation.summary}`,
    );
  }
  for (const file of stale) {
    console.error(`[merge-fidelity] allowlist entry suppresses nothing: ${file}`);
  }
  for (const file of unpinned) {
    console.error(`[merge-fidelity] allowlist entry must pin mainBlob: ${file}`);
  }
  if (scan.violations.length > 0) {
    console.error(
      `[merge-fidelity] FAIL: ${
        scan.violations.length
      } file(s) differ from main after a merge; ` +
        "restore main's version or add a reviewed { file, reason } allowlist entry",
    );
  }
  if (stale.length > 0) {
    console.error(
      `[merge-fidelity] FAIL: ${stale.length} allowlist entry(ies) added by ` +
        "this branch never suppressed a violation; remove them or widen the reason",
    );
  }
  if (unpinned.length > 0) {
    console.error(
      `[merge-fidelity] FAIL: ${unpinned.length} new allowlist entry(ies) have ` +
        "no mainBlob pin; add the main-side blob they were reviewed against",
    );
  }
  return 1;
};

runCli(argv => main(parseMergeFidelityArgs(argv)), import.meta.url);

export {
  allowlistAtRef,
  blobId,
  diffSummary,
  fileContent,
  filesChangedOrNull,
  findMergeReverts,
  loadAllowlistPins,
  main,
  mergeTreeOfOrNull,
  normalizeRepoPath,
  parentsOf,
  parseMergeFidelityArgs,
  patchHunks,
  patchPreservesMainOrNull,
  isExcusedByPin,
  printHelp,
  scanMergeReverts,
  staleAllowlist,
  staleNewEntries,
};
