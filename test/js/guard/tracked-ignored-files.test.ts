// test/js/guard/tracked-ignored-files - the index never holds a file an ignore rule covers.
//
// `git add -f` (or .gitignore drift) can put ignored content into the repository,
// where it hides from `git status` and gets edited as if it were source. The
// tracked set is the authority: `git ls-files -ci --exclude-standard` lists
// cached files that an ignore rule matches, and it must stay empty.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

type ScanResult =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** `git ls-files` output as paths; a blank line is not an entry. */
const parseListing = (stdout: string): string[] =>
  stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

/** Run one git listing. A non-zero exit is data, not an empty result: the
 *  caller reports it instead of treating it as "nothing found". */
const runGit = (args: readonly string[]): ScanResult => {
  try {
    const stdout = execFileSync("git", [...args], { cwd: ROOT, encoding: "utf8" });
    return { ok: true, files: parseListing(stdout) };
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

describe("tracked files are never ignored", () => {
  it("scans the real index and the real ignore rules", () => {
    const tracked = runGit(["ls-files"]);
    expect(tracked.ok).toBe(true);
    if (!tracked.ok) return;
    expect(tracked.files.length).toBeGreaterThan(1000);
    // The ignore machinery is live: a path .gitignore covers is reported.
    expect(runGit(["check-ignore", "--no-index", "foliplus/dist/probe.js"]).ok).toBe(
      true,
    );
  });

  it("has no tracked file matching an ignore rule", () => {
    expect(scanProblems(runGit(["ls-files", "-ci", "--exclude-standard"]))).toEqual([]);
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
