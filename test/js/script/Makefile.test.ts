import { existsSync, readFileSync } from "fs";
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
// `lint` chain is the guard list. Both used to be copied into prose (the
// README table named five of sixteen guards, the Makefile comment said "ten"),
// so a stale copy could only be found by reading. These tests derive the real
// lists and assert the copies agree - or, where a copy was removed, that it
// cannot come back as a second pytest command line.
const PKG = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf-8")) as {
  scripts: Record<string, string>;
};
const TEST_YAML = readFileSync(
  resolve(ROOT, ".github", "workflows", "test.yaml"),
  "utf-8",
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
  it("lint-js runs the same commands as the CI jobs", () => {
    const ciCommands = [
      ...TEST_YAML.matchAll(/^\s*-\s+run:\s+(npm run [\w:]+)\s*$/gm),
    ].map(m => m[1]);
    for (const cmd of ["npm run format:check", "npm run lint", "npm run typecheck"]) {
      expect(ciCommands, `${cmd} missing from test.yaml`).toContain(cmd);
      expect(recipe("lint-js"), `${cmd} missing from make lint-js`).toContain(cmd);
    }
    // Exactly the CI trio: a local-only or CI-only gate must be added on both
    // sides in the same commit.
    expect(recipe("lint-js")).toEqual([
      "npm run format:check",
      "npm run lint",
      "npm run typecheck",
    ]);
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

  it("Makefile prose carries no guard count to drift", () => {
    // "ten repo-local guards" / "ten script/check .mjs gates" were both wrong.
    // A count in a comment cannot be generated, so it must not exist.
    const prose = MAKEFILE.filter(line => line.trim().startsWith("#")).join("\n");
    expect(prose).not.toMatch(
      /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:repo-local|script\/check)/i,
    );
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
