// test/js/guard/file-name-case.test.ts — TS module filenames stay lower-camelCase; legacy PascalCase files are a burn-down allowlist.
import { existsSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The strict shape is ^[a-z][A-Za-z0-9]*\.ts$ on production modules. Test and
// fixture stems follow the same case rule segment by segment (the repository's
// kebab-case tooling mirrors and dotted aspect tests are established naming,
// owned by test-path-mirror, not by this case guard). index/barrel, the
// generated registry and .d.ts declaration files are explicit exemptions.
// Every allowlisted file MUST be deleted or renamed in stage E; entries are
// burn-down only: a stale or newly added entry fails the integrity test below.
const ROOT = process.cwd();
const JS_DIR = resolve(ROOT, "foliplus/js");
const TEST_DIR = resolve(ROOT, "test/js");
const TEST_REL = "test/js";
// Tooling mirrors of script/** keep their own kebab/Make naming; they are not
// foliplus/js modules and have no production counterpart to case-match.
const TOOLING_PREFIX = "test/js/script/";

const MODULE = /^[a-z][A-Za-z0-9]*$/;
const PROD_EXEMPT = new Set(["index.ts", "config-schema.ts", "_shared-registry.ts"]);

/** Legacy PascalCase modules: reason names the stage-E deletion/rename that
 *  removes the entry. Never add a new file here — fix the filename instead. */
const ALLOWED: Record<string, string> = {
  "foliplus/js/BaseControl.ts":
    "stage E: root module lowercased to baseControl.ts with the runtime registration sweep",
  "foliplus/js/core/event/EventBus.ts":
    "stage E: event/ folded into lifecycle; renamed eventBus.ts on the move",
  "foliplus/js/control/LayerControl/domain/LayerIntentStore.ts":
    "stage E: domain/ folds into model/resolve; renamed layerIntentStore.ts or removed with the store",
  "foliplus/js/core/layer/LayerInfoRegistry.ts":
    "stage E: registry moves into model/ as layerInfoRegistry.ts",
  "foliplus/js/core/layer/runtime/LayerFactory.ts":
    "stage E: runtime/ rename to layerFactory.ts (kept per design §6)",
  "foliplus/js/core/layer/runtime/LayerRuntimeStore.ts":
    "stage E: deleted when presence merges (design §6 deletion list)",
  "foliplus/js/core/layer/runtime/LayerSurface.ts":
    "stage E: runtime/ rename to layerSurface.ts (kept per design §6)",
  "foliplus/js/core/layer/runtime/PaneLedger.ts":
    "stage E: merged into panes.ts (design §6 deletion list)",
  "foliplus/js/core/layer/runtime/PaneManager.ts":
    "stage E: runtime/ rename to paneManager.ts (kept per design §6)",
  "foliplus/js/core/layer/runtime/SurfaceIndex.ts":
    "stage E: deleted/merged into presence.ts (design §6 deletion list)",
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
        return !(`foliplus/js/${mirrored}` in ALLOWED);
      });
    expect(
      bad,
      "PascalCase test/fixture stem without an allowlisted production mirror",
    ).toEqual([]);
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
      if (!reason.trim()) issues.push(`${rel}: missing stage-E removal reason`);
      return issues;
    });
    expect(problems).toEqual([]);
  });
});
