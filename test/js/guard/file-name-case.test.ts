import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/file-name-case.test.ts — TS module filenames stay lower-camelCase; legacy PascalCase files are a burn-down allowlist.
import { existsSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The strict shape is ^[a-z][A-Za-z0-9]*\.ts$ on production modules. Test and
// fixture stems follow the same case rule segment by segment (the repository's
// kebab-case tooling mirrors and dotted aspect tests are established naming,
// owned by test-path-mirror, not by this case guard). index/barrel, the
// generated registry and .d.ts declaration files are explicit exemptions.
// script/** entry modules are scanned too: MJS/TS/CJS names must be kebab-case
// or lower-camelCase (no underscores, no doubled hyphens, no uppercase start).
// Python checkers under script/check stay snake_case by language convention and
// are out of this scan. test/js/script tooling mirrors stay owned by
// test-path-mirror, and browser fixtures keep their snake_case data naming.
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
const SCRIPT_DIR = resolve(ROOT, "script");
// Kebab-case or lower-camelCase, one style per name (no fooBar-baz mixes, no
// doubled hyphens): script entry names are not modules with a fixed style.
const SCRIPT_MODULE = /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|[a-z][A-Za-z0-9]*)$/;
const scriptNameOk = (name: string): boolean =>
  SCRIPT_MODULE.test(name.replace(/\.(mjs|ts|cjs)$/, ""));

const MODULE = /^[a-z][A-Za-z0-9]*$/;
const PROD_EXEMPT = new Set(["index.ts", "config-schema.ts", "_shared-registry.ts"]);

/** Legacy PascalCase modules: the reason names a real rename or delete action.
 *  The tracking card lives in the PR; internal ids stay out of source. Never
 *  add a new file here — fix the filename instead. */
const ALLOWED: Record<string, string> = {
  "foliplus/js/BaseControl.ts": "rename when the owning tier moves; no earlier card",
};

const relOf = (file: string): string => relative(ROOT, file).split(sep).join("/");
const stemOf = (name: string): string => name.replace(/\.ts$/, "");
const caseOk = (stem: string): boolean =>
  stem
    .split(/[.-]/)
    .filter(Boolean)
    .every(part => MODULE.test(part));

describe("file-name case", () => {
  it("production modules use lower-camelCase filenames", () => {
    const bad = [...walkFiles(JS_DIR, { extensions: [".ts"] })]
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
    const bad = [...walkFiles(TEST_DIR, { extensions: [".ts"] })]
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
      if (!/^(rename when|rename-with-stage-E|delete)/.test(reason)) {
        issues.push(`${rel}: reason must name a real rename or delete action`);
      }
      return issues;
    });
    expect(problems).toEqual([]);
  });

  it("script entry names stay kebab-case or lower-camelCase", () => {
    const files = [
      ...walkFiles(SCRIPT_DIR, { extensions: [".mjs", ".ts", ".cjs"] }),
    ].map(relOf);
    expect(files.length, "script/ scan must not be empty").toBeGreaterThan(40);
    expect(
      files.some(rel => rel.endsWith(".py")),
      "Python checkers are snake_case and out of scope",
    ).toBe(false);
    const bad = files.filter(rel => !scriptNameOk(basename(rel)));
    expect(bad, "script entry name must be kebab-case or lower-camelCase").toEqual([]);
  });

  it("the script name rule rejects the shapes it exists to catch", () => {
    const rejected = [
      "bad_name.mjs",
      "Bad.mjs",
      "foo--bar.mjs",
      "fooBar-baz.mjs",
      "foo-.mjs",
    ];
    expect(rejected.filter(scriptNameOk)).toEqual([]);
    const accepted = [
      "args.mjs",
      "build.mjs",
      "bundle-size-check.mjs",
      "prPresence.ts",
    ];
    expect(accepted.filter(name => !scriptNameOk(name))).toEqual([]);
  });
});
