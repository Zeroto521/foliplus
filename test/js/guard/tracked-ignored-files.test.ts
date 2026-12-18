// test/js/guard/tracked-ignored-files - the index never holds a file the repository's .gitignore covers.
//
// `git add -f` (or .gitignore drift) can put ignored content into the repository,
// where it hides from `git status` and gets edited as if it were source. The scan
// reads only the repository's own .gitignore files: a global excludes file or
// .git/info/exclude belongs to one developer's machine and must not turn this red.
// `--exclude-per-directory` still reads an untracked nested .gitignore, so a test
// below fails if one appears: every ignore file must be tracked to be part of the
// repository's rules.
import { ROOT } from "#test/path.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The repository's own ignore files, in git's per-directory form. Not
 *  `--exclude-standard`: that also reads the machine-global excludes file and
 *  `.git/info/exclude`, which are not part of the repository. */
const REPO_EXCLUDES = [
  "--exclude-from=.gitignore",
  "--exclude-per-directory=.gitignore",
] as const;
const LIST_ARGS = ["ls-files", "-ci", "-z", ...REPO_EXCLUDES] as const;

type ScanResult =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** `git ls-files` output as paths; blank entries are not files. A `-z` listing is
 *  NUL-delimited and is never trimmed: a name may legitimately start or end with
 *  whitespace, or contain a newline, and trimming or splitting on newlines would
 *  report a different path. Non `-z` probes keep the line split. */
const parseListing = (stdout: string, nulDelimited: boolean): string[] =>
  nulDelimited
    ? stdout.split("\0").filter(entry => entry !== "")
    : stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

/** Run one git command. A non-zero exit is data, not an empty result: the
 *  caller reports it instead of treating it as "nothing found". */
const runGit = (
  args: readonly string[],
  config: readonly string[] = [],
): ScanResult => {
  try {
    const stdout = execFileSync(
      "git",
      [...config.flatMap(entry => ["-c", entry]), ...args],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    return { ok: true, files: parseListing(stdout, args.includes("-z")) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

/** Problems with one scan: a failed command never passes as an empty scan. */
const scanProblems = (result: ScanResult): string[] =>
  result.ok
    ? result.files.map(file => `${file}: tracked file matches .gitignore`)
    : [`the ignore scan failed: ${result.error}`];

/** Every .gitignore the scan can read (`--exclude-per-directory`) must be
 *  tracked: an untracked nested one is a developer's file, not the repository's
 *  rules. Pure so the untracked case is injected RED. */
const untrackedIgnoreProblems = (
  tracked: ScanResult,
  untracked: ScanResult,
  ignored: ScanResult,
): string[] => {
  const problems: string[] = [];
  for (const result of [tracked, untracked, ignored]) {
    if (!result.ok) problems.push(`the ignore-file scan failed: ${result.error}`);
  }
  if (!tracked.ok || !untracked.ok || !ignored.ok) return problems;
  if (tracked.files.length === 0) problems.push("no tracked ignore file found");
  for (const file of [...untracked.files, ...ignored.files]) {
    problems.push(`${file}: untracked ignore file`);
  }
  return problems;
};

describe("tracked files are never ignored", { timeout: 60_000 }, () => {
  it("scans the real index and the real ignore rules", () => {
    const tracked = runGit(["ls-files", "-z"]);
    expect(tracked.ok).toBe(true);
    if (!tracked.ok) return;
    expect(tracked.files.length).toBeGreaterThan(1000);
    // The ignore machinery is live: a path .gitignore covers is reported, and
    // the matching source is the repository's .gitignore - not a machine-global
    // excludes file (`check-ignore` has no exclude-args option; `-v` names the
    // source that won).
    const probe = runGit([
      "check-ignore",
      "-v",
      "--no-index",
      "foliplus/dist/probe.js",
    ]);
    expect(probe.ok).toBe(true);
    if (probe.ok) expect(probe.files[0]).toMatch(/(^|\/)\.gitignore:\d+:/);
  });

  it("has no tracked file matching the repository's ignore rules", () => {
    expect(scanProblems(runGit(LIST_ARGS))).toEqual([]);
  });

  it("isolates the scan from a machine-global excludes file", () => {
    const dir = mkdtempSync(join(tmpdir(), "foliplus-ignore-"));
    try {
      const excludes = join(dir, "excludes");
      // Both a global-only path and the probe path: the probe assertion below
      // is only meaningful if the same global file also matches the probe.
      writeFileSync(excludes, "package.json\nfoliplus/dist/probe.js\n");
      const config = [`core.excludesFile=${excludes}`];
      // Positive control: without isolation git honours the machine-global file.
      const loose = runGit(["ls-files", "-ci", "-z", "--exclude-standard"], config);
      expect(loose.ok).toBe(true);
      if (!loose.ok) return;
      expect(loose.files).toContain("package.json");
      // Global-only positive control: package.json is matched by the global
      // file alone, so -v must name that file - proving the attribution below
      // can distinguish a global match from a repository one.
      const globalOnly = runGit(
        ["check-ignore", "-v", "--no-index", "package.json"],
        config,
      );
      expect(globalOnly.ok).toBe(true);
      if (globalOnly.ok) {
        expect(globalOnly.files[0]).toContain("excludes");
        expect(globalOnly.files[0]).not.toMatch(/(^|\/)\.gitignore:\d+:/);
      }
      // The probe stays attributed to .gitignore even with the global file set:
      // repository rules outrank core.excludesFile.
      const probe = runGit(
        ["check-ignore", "-v", "--no-index", "foliplus/dist/probe.js"],
        config,
      );
      expect(probe.ok).toBe(true);
      if (probe.ok) expect(probe.files[0]).toMatch(/(^|\/)\.gitignore:\d+:/);
      // The guard reads the repository's .gitignore only.
      expect(runGit(LIST_ARGS, config)).toEqual({ ok: true, files: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes a clean scan", () => {
    expect(scanProblems({ ok: true, files: [] })).toEqual([]);
  });

  it("keeps -z names exact: no trim, no newline split", () => {
    expect(parseListing(" leading.ts\0trailing.ts \0a\nb.ts\0", true)).toEqual([
      " leading.ts",
      "trailing.ts ",
      "a\nb.ts",
    ]);
    expect(parseListing(" padded.ts \nnext.ts\n", false)).toEqual([
      "padded.ts",
      "next.ts",
    ]);
  });

  it("reads only ignore files the repository tracks", () => {
    const tracked = runGit(["ls-files", "-z", "*.gitignore"]);
    const untracked = runGit([
      "ls-files",
      "-o",
      "--exclude-standard",
      "-z",
      "*.gitignore",
    ]);
    const ignored = runGit([
      "ls-files",
      "-o",
      "-i",
      "--exclude-standard",
      "-z",
      "*.gitignore",
    ]);
    expect(untrackedIgnoreProblems(tracked, untracked, ignored)).toEqual([]);
    // RED: a nested untracked ignore file changes what --exclude-per-directory reads.
    expect(
      untrackedIgnoreProblems(
        { ok: true, files: [".gitignore"] },
        { ok: true, files: ["nested/.gitignore"] },
        { ok: true, files: [] },
      ),
    ).toEqual(["nested/.gitignore: untracked ignore file"]);
    // RED: the ignored half of the same scan is a separate input, not dead.
    expect(
      untrackedIgnoreProblems(
        { ok: true, files: [".gitignore"] },
        { ok: true, files: [] },
        { ok: true, files: ["nested/.gitignore"] },
      ),
    ).toEqual(["nested/.gitignore: untracked ignore file"]);
    // RED: a failed ignored scan is reported, not read as an empty result.
    expect(
      untrackedIgnoreProblems(
        { ok: true, files: [".gitignore"] },
        { ok: true, files: [] },
        { ok: false, error: "boom" },
      ),
    ).toEqual(["the ignore-file scan failed: boom"]);
  });

  it("RED: an injected ignored tracked file is reported", () => {
    expect(scanProblems({ ok: true, files: ["foo.log", "build/x.js"] })).toEqual([
      "foo.log: tracked file matches .gitignore",
      "build/x.js: tracked file matches .gitignore",
    ]);
  });

  it("RED: a failed command is a problem, not an empty pass", () => {
    expect(scanProblems({ ok: false, error: "git not found" })).toEqual([
      "the ignore scan failed: git not found",
    ]);
  });
});
