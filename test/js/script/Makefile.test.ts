import { existsSync, readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

// Resolved against cwd, matching build.mjs's `root: "."` default — the same
// repo root every build target asserts on.
const ROOT = resolve(".");
const MAKEFILE = readFileSync(resolve(ROOT, "Makefile"), "utf-8").split("\n");

/** Index of a target's header line, or -1. Skips ``.PHONY``/``.DEFAULT`` entries. */
const at = (target: string): number => {
  const re = new RegExp(`^${target}:`);
  return MAKEFILE.findIndex(l => re.test(l) && !l.startsWith("."));
};

/** Pre-requisite names of a target, e.g. ``test-js:`` -> ``["build-js-dev"]``. */
const prereqs = (target: string): string[] => {
  const idx = at(target);
  expect(idx, `${target}:`).toBeGreaterThan(-1);
  return MAKEFILE[idx]
    .slice(target.length + 1)
    .split(":")[0]
    .split("\t")[0]
    .trim()
    .split(/\s+/)
    .filter(Boolean);
};

/** Recipe lines of a target. */
const recipe = (target: string): string[] => {
  const start = at(target) + 1;
  expect(start, `${target}:`).toBeGreaterThan(1);
  const out: string[] = [];
  for (let i = start; i < MAKEFILE.length; i += 1) {
    const line = MAKEFILE[i];
    if (line.startsWith("\t")) {
      out.push(line.trim());
      continue;
    }
    if (line.trim()) break;
  }
  return out;
};

/** Every target name and its recipe lines. */
const allTargets = (): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (let i = 0; i < MAKEFILE.length; i += 1) {
    const line = MAKEFILE[i];
    if (line.startsWith("\t")) continue;
    const name = line.split(":")[0].trim();
    if (!name) continue;
    const lines: string[] = [];
    for (let j = i + 1; j < MAKEFILE.length; j += 1) {
      if (MAKEFILE[j].startsWith("\t")) {
        lines.push(MAKEFILE[j].trim());
        continue;
      }
      if (MAKEFILE[j].trim()) break;
    }
    out.set(name, lines);
  }
  return out;
};

// ``foliplus/dist/`` is gitignored, so a fresh checkout has no build output and
// the artifact tests in build.test.ts cannot pass until it is built. The test
// targets therefore must not be runnable standalone without building first.
describe("test targets build before asserting on dist/", () => {
  it("dist is not tracked, so build output is never checked in", () => {
    const ignore = readFileSync(resolve(ROOT, ".gitignore"), "utf-8").split("\n");
    expect(ignore.some(l => l.replace(/\s/g, "") === "foliplus/dist/")).toBe(true);
  });

  it.each([
    ["test"],
    ["test-python"],
    ["test-python-fast"],
    ["test-browser"],
    ["test-js"],
  ])("%s builds the JS bundle before running", target => {
    expect(prereqs(target)).toContain("build-js-dev");
  });

  it.each([["test"], ["test-python"], ["test-python-fast"], ["test-browser"]])(
    "%s verifies the bundle is complete before running Python",
    target => {
      expect(recipe(target)).toContain("npm run build:verify");
    },
  );

  it("no target runs the JS suite without having built the bundle", () => {
    for (const [target, lines] of allTargets()) {
      if (lines.some(l => /^npm (test|run test)/.test(l))) {
        expect(
          prereqs(target),
          `${target} runs the JS suite but does not depend on build-js-dev`,
        ).toContain("build-js-dev");
      }
    }
  });

  it("build-js-dev writes the dev bundle the artifact tests assert on", () => {
    expect(recipe("build-js-dev")).toContain("npm run build:dev");
  });
  it("defines every target exactly once (one owner per name)", () => {
    // A second recipe block for one name silently overrides the first, so the
    // owner guard asserts the target list has no duplicate.
    // Only a line that starts with a name and a colon is a rule header; recipe
    // bodies (shell "fi", "done") are indented and never match.
    const names = MAKEFILE.map(
      line => (line.match(/^([A-Za-z0-9_.-]+):/) ?? [])[1],
    ).filter((name): name is string => name !== undefined && !name.startsWith("."));
    const dupes = names.filter((name, index) => names.indexOf(name) !== index);
    expect(dupes).toEqual([]);
  });
});

// The Makefile is the local entry point for CI's jobs, and package.json's
// `lint` chain is the guard list. Both used to be copied into prose (the README
// table named a handful of guards, the Makefile comment carried its own count),
// so a stale copy could only be found by reading. These tests derive the real
// lists from the workflow and package.json and assert the copies agree - or,
// where a copy was removed, that it cannot come back as a second pytest command
// line or a second count.
const PKG = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf-8")) as {
  scripts: Record<string, string>;
};
const TEST_YAML = readFileSync(
  resolve(ROOT, ".github", "workflows", "test.yaml"),
  "utf-8",
);

/** One `jobs:` entry: its name and every single-line `run:` value under it. */
interface CiJob {
  name: string;
  runs: string[];
}

/**
 * Parse the `jobs:` map of a workflow. A job header is a two-space-indented
 * `<name>:` line and its body ends at the next header. Multi-line `run: |` /
 * `run: >` blocks are shell bodies, not gate commands, so only the single-line
 * form is read.
 */
const ciJobs = (yaml: string): CiJob[] => {
  // The checkout may be CRLF; `.` does not match `\r`, so normalize first.
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex(line => /^jobs:\s*$/.test(line));
  expect(start, "the workflow has no jobs: map").toBeGreaterThan(-1);
  const jobs: CiJob[] = [];
  for (const line of lines.slice(start + 1)) {
    // A GitHub workflow job id may use any of [A-Za-z0-9_-] and may start with
    // a letter or an underscore; release.yaml already uses mixed-case ids
    // (TestPyPI, PyPI), so a lowercase-only header would silently skip a real
    // job and the gate list would stop matching.
    const header = /^ {2}([A-Za-z_][A-Za-z0-9_-]*):\s*$/.exec(line);
    if (header) {
      jobs.push({ name: header[1], runs: [] });
      continue;
    }
    const run = /^\s+(?:-\s+)?run:\s+(.+)$/.exec(line);
    if (!run || jobs.length === 0) continue;
    const value = run[1].trim();
    if (!/^[>|]/.test(value)) jobs[jobs.length - 1].runs.push(value);
  }
  return jobs;
};

/** The npm script a `run:` step invokes, or null. */
const npmScript = (run: string): string | null => {
  const m = /^npm run ([\w:-]+)/.exec(run);
  return m ? `npm run ${m[1]}` : null;
};

/** Whether a `run:` step invokes a make target (`make x`, `uv run make x`). */
const isMakeStep = (run: string): boolean => /(?:^|\s)make\s+[\w-]+/.test(run);

/**
 * The workflow jobs that are quality gates rather than test runs: they invoke
 * npm scripts and no make target. `make lint-js` must be exactly their scripts,
 * in file order, so an npm gate job cannot exist CI-only.
 */
const localGateCommands = (yaml: string): string[] =>
  ciJobs(yaml)
    .filter(
      job =>
        job.runs.some(run => npmScript(run) !== null) && !job.runs.some(isMakeStep),
    )
    .flatMap(job =>
      job.runs.map(npmScript).filter((script): script is string => script !== null),
    );

/** `node script/check/<name>.mjs <flags>` invocations in a lint chain. */
const lintGuards = (lint: string): string[] =>
  [...lint.matchAll(/node (script\/check\/[\w.-]+\.mjs)([^&]*)/g)].map(m =>
    `${m[1]}${m[2]}`.trim(),
  );

/** Mirror test for one guard invocation (`check/x.mjs --flag` -> x.test.ts). */
const mirrorPath = (invocation: string): string => {
  const stem = invocation
    .split(/\s+/)[0]
    .replace(/^script\/check\//, "")
    .replace(/\.mjs$/, "");
  return resolve(ROOT, "test", "js", "script", "check", `${stem}.test.ts`);
};

describe("local entry points mirror CI", () => {
  it("lint-js is every CI job that runs npm and no make target", () => {
    // The commands are derived from the workflow, never listed here: renaming,
    // reordering or adding one in CI fails until `make lint-js` matches. A test
    // job (`make test-js`, `uv run make ...`) is a run, not a gate, so its npm
    // steps stay out.
    const gates = localGateCommands(TEST_YAML);
    expect(gates.length, "no npm gate job parsed from test.yaml").toBeGreaterThan(0);
    expect(recipe("lint-js")).toEqual(gates);
  });

  it("the gate parser reads commands and skips make and folded bodies", () => {
    // Counter-proof: without it the equality above would keep passing after the
    // parser stopped matching (an empty or wildcard match).
    const synthetic = [
      "jobs:",
      "  gates:",
      "    steps:",
      "      - run: npm run gate-a",
      "  tests:",
      "    steps:",
      "      - run: make test-js",
      "      - run: npm run test:watch",
      "  probe:",
      "    steps:",
      "      - run: >-",
      "          npm run folded-body",
    ].join("\n");
    expect(localGateCommands(synthetic)).toEqual(["npm run gate-a"]);
  });

  it("every guard in the lint chain exists and has a mirror test", () => {
    const invocations = lintGuards(PKG.scripts.lint);
    expect(invocations.length).toBeGreaterThanOrEqual(5);
    // A repeated invocation must differ by flags (style-mode runs in two modes
    // on purpose); an exact duplicate is a copy-paste.
    expect(new Set(invocations).size).toBe(invocations.length);
    for (const invocation of invocations) {
      const file = invocation.split(/\s+/)[0];
      expect(existsSync(resolve(ROOT, file)), `${file} does not exist`).toBe(true);
      expect(existsSync(mirrorPath(invocation)), `${file}: no mirror test`).toBe(true);
    }
  });

  it("still rejects a guard that maps to nothing", () => {
    // Counter-proof: without it the loop above would keep passing after the
    // list parser stopped matching (e.g. a relaxed prefix or a wildcard).
    expect(lintGuards("node script/check/never-exists.mjs --check")).toEqual([
      "script/check/never-exists.mjs --check",
    ]);
    expect(existsSync(mirrorPath("script/check/never-exists.mjs"))).toBe(false);
  });

  it("script/README does not keep a second copy of the guard list", () => {
    // The table named five of sixteen guards. A list in prose is a copy that
    // drifts; if this block names guards at all, it is that copy again.
    const readme = readFileSync(resolve(ROOT, "script", "README.md"), "utf-8");
    const guardDocs =
      readme.split("## Lint-wired JS guards")[1]?.split("\n## ")[0] ?? "";
    expect(guardDocs.length).toBeGreaterThan(0);
    expect(guardDocs).toContain("package.json");
    expect([...guardDocs.matchAll(/check\/[\w-]+\.mjs/g)].map(m => m[0])).toEqual([]);
  });

  it("prose carries no guard count to drift", () => {
    // A count in prose cannot be generated, so it must not exist - in the
    // Makefile comments or in the README that indexes the same guards.
    const prose = [
      MAKEFILE.filter(line => line.trim().startsWith("#")).join("\n"),
      readFileSync(resolve(ROOT, "script", "README.md"), "utf-8"),
    ].join("\n");
    const count = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
    expect(prose).not.toMatch(
      new RegExp(
        String.raw`\b${count}\s+(?:of\s+${count}\s+)?(?:repo-local|script/check|guards?)\b`,
        "i",
      ),
    );
  });

  it("documents a runtime for every Python guard", () => {
    // The runtime matrix is the index of where each `.py` guard runs, and a row
    // cannot be generated, so the test keeps the index complete instead.
    const readme = readFileSync(resolve(ROOT, "script", "README.md"), "utf-8");
    const matrix = readme.split("## Guard runtime matrix")[1]?.split("\n## ")[0] ?? "";
    expect(matrix.length, "script/README.md has no runtime matrix").toBeGreaterThan(0);
    const guards = readdirSync(resolve(ROOT, "script", "check"))
      .filter(name => name.endsWith(".py"))
      .sort();
    expect(guards.length, "no .py guards found").toBeGreaterThan(5);
    const undocumented = guards.filter(guard => !matrix.includes(`\`${guard}\``));
    expect(
      undocumented,
      "every script/check/*.py guard needs a row in the runtime matrix",
    ).toEqual([]);
  });

  it("the runtime matrix names only real guards and a run location", () => {
    // The existing assertion covers guard -> row. This is the reverse and the
    // truth check: a row that names a guard that no longer exists is stale, and
    // a row with an empty "Runs where" cell documents nothing.
    const readme = readFileSync(resolve(ROOT, "script", "README.md"), "utf-8");
    const matrix = readme.split("## Guard runtime matrix")[1]?.split("\n## ")[0] ?? "";
    const rows = [...matrix.matchAll(/^\|\s*`([^`]+)`\s*\|\s*(.+?)\s*\|\s*$/gm)].map(
      match => ({ guard: match[1], runs: match[2].trim() }),
    );
    expect(rows.length, "the runtime matrix is empty").toBeGreaterThan(0);
    const guards = new Set(
      readdirSync(resolve(ROOT, "script", "check"))
        .filter(name => name.endsWith(".py"))
        .sort(),
    );
    for (const row of rows) {
      expect(
        guards.has(row.guard),
        `${row.guard}: matrix row names a guard that does not exist`,
      ).toBe(true);
      expect(
        row.runs.length,
        `${row.guard}: matrix row carries no run location`,
      ).toBeGreaterThan(0);
    }
  });

  it("keeps the pytest flags in one variable, not four copies", () => {
    const covLines = MAKEFILE.filter(line => line.includes("--cov="));
    expect(covLines).toHaveLength(1);
    expect(covLines[0]).toMatch(/^PYTEST_COV\s*=/);
    for (const target of ["test", "test-python", "test-python-fast", "test-browser"]) {
      const pytestLines = recipe(target).filter(line => /pytest/i.test(line));
      expect(pytestLines.length, target).toBeGreaterThan(0);
      for (const line of pytestLines) {
        expect(line.startsWith("$(PYTEST"), `${target}: ${line}`).toBe(true);
      }
    }
  });

  it("declares every target phony (no target is a file)", () => {
    const phony = new Set(
      MAKEFILE.flatMap(line => {
        const m = /^\.PHONY\s*:\s*(.+?)\s*$/.exec(line);
        return m ? m[1].split(/\s+/).filter(Boolean) : [];
      }),
    );
    const targets = MAKEFILE.map(
      line => (/^([a-z][a-z0-9-]*):/.exec(line) ?? [])[1],
    ).filter((name): name is string => name !== undefined);
    expect(targets.length).toBeGreaterThan(10);
    expect(targets.filter(target => !phony.has(target))).toEqual([]);
  });
});
