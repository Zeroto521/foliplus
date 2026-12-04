// test/js/guard/file-name-case.test.ts — TS module filenames stay lower-camelCase; legacy PascalCase files are a burn-down allowlist.
import { existsSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The strict shape is ^[a-z][A-Za-z0-9]*\.ts$ on production modules. Test and
// fixture stems follow the same case rule segment by segment (the repository's
// kebab-case tooling mirrors and dotted aspect tests are established naming,
// owned by test-path-mirror, not by this case guard). index/barrel, the
// generated registry and .d.ts declaration files are explicit exemptions.
// index.ts barrels are exempt at any depth (including control/<Name>/index.ts):
// a barrel forwards symbols, it does not consume them.
// Every allowlisted file MUST be deleted or renamed by the tracked burn-down
// card; entries are burn-down only, and a stale or newly added entry fails the
// integrity test below.
// Vitest's module runner exposes a non-file import.meta.url, so the repo root
// comes from cwd (vitest always runs from the repo root).
const ROOT = process.cwd();
const JS_DIR = resolve(ROOT, "foliplus/js");
const TEST_DIR = resolve(ROOT, "test/js");
const TEST_REL = "test/js";
// Tooling mirrors of script/** keep their own kebab/Make naming; they are not
// foliplus/js modules and have no production counterpart to case-match.
const TOOLING_PREFIX = "test/js/script/";

const MODULE = /^[a-z][A-Za-z0-9]*$/;
const PROD_EXEMPT = new Set(["index.ts", "config-schema.ts", "_shared-registry.ts"]);

/** Legacy PascalCase modules: the reason names a real rename or delete action.
 *  The tracking card lives in the PR; internal ids stay out of source. Never
 *  add a new file here — fix the filename instead. */
const ALLOWED: Record<string, string> = {
  "foliplus/js/BaseControl.ts": "rename when the owning tier moves; no earlier card",
  "foliplus/js/core/layer/LayerInfoRegistry.ts":
    "rename-with-stage-E (registry moves into model/ as layerInfoRegistry.ts)",
  "foliplus/js/core/layer/runtime/PaneLedger.ts":
    "delete and merge into panes.ts (design deletion list)",
  "foliplus/js/core/layer/runtime/SurfaceIndex.ts":
    "delete and merge into presence.ts (design deletion list)",
};

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() && entry.name.endsWith(".ts") ? [full] : [];
  });

const relOf = (file: string): string => relative(ROOT, file).split(sep).join("/");
const stemOf = (name: string): string => name.replace(/\.ts$/, "");
const caseOk = (stem: string): boolean =>
  stem
    .split(/[.-]/)
    .filter(Boolean)
    .every(part => MODULE.test(part));

/** A test/fixture of an allowlisted legacy module inherits its entry. An ASPECT
 *  test of one inherits it through the module segment: the dotted-aspect rule
 *  and the PascalCase burn-down compose, so "<LegacyModule>.<aspect>.test.ts"
 *  is legal while the module itself is still allowlisted. */
const mirrorAllowed = (mirrored: string): boolean =>
  mirrored in ALLOWED ||
  // Drop the single aspect segment ("<Module>.<aspect>.ts" -> "<Module>.ts").
  mirrored.replace(/\.[^./]+\.ts$/, ".ts") in ALLOWED;

describe("file-name case", () => {
  it("production modules use lower-camelCase filenames", () => {
    const bad = walk(JS_DIR)
      .map(relOf)
      .filter(rel => {
        const name = basename(rel);
        if (PROD_EXEMPT.has(name) || name.endsWith(".d.ts")) return false;
        return !MODULE.test(stemOf(name)) && !(rel in ALLOWED);
      });
    expect(
      bad,
      "new PascalCase .ts under foliplus/js — rename to lower-camelCase",
    ).toEqual([]);
  });

  it("test and fixture stems follow the same case rule", () => {
    const bad = walk(TEST_DIR)
      .map(relOf)
      .filter(rel => {
        if (rel.startsWith(TOOLING_PREFIX)) return false;
        const name = basename(rel);
        if (name.endsWith(".d.ts")) return false;
        const stem = name.replace(/(\.test|\.fixture)?\.ts$/, "");
        if (caseOk(stem)) return false;
        // A test/fixture of an allowlisted legacy module inherits its entry.
        const mirrored = rel
          .slice(TEST_REL.length + 1)
          .replace(/(\.test|\.fixture)\.ts$/, ".ts");
        return !mirrorAllowed(`foliplus/js/${mirrored}`);
      });
    expect(
      bad,
      "PascalCase test/fixture stem without an allowlisted production mirror",
    ).toEqual([]);
  });

  it("lets an aspect test of an allowlisted legacy module inherit its entry", () => {
    expect(mirrorAllowed("foliplus/js/core/layer/LayerInfoRegistry.transient.ts")).toBe(
      true,
    );
    // Negative control: an unlisted PascalCase module still has no entry.
    expect(mirrorAllowed("foliplus/js/core/layer/NewThing.transient.ts")).toBe(false);
    // And a listed module's own file still passes.
    expect(mirrorAllowed("foliplus/js/BaseControl.ts")).toBe(true);
  });

  it("keeps the burn-down allowlist exact: present, violating and annotated", () => {
    const problems = Object.entries(ALLOWED).flatMap(([rel, reason]) => {
      const issues: string[] = [];
      if (!existsSync(resolve(ROOT, rel))) {
        issues.push(`${rel}: stale entry, the file is gone — remove it`);
      }
      if (MODULE.test(stemOf(basename(rel)))) {
        issues.push(`${rel}: no longer violates the rule — remove it`);
      }
      if (!/^(rename when|rename-with-stage-E|delete)/.test(reason)) {
        issues.push(`${rel}: reason must name a real rename or delete action`);
      }
      return issues;
    });
    expect(problems).toEqual([]);
  });
});
