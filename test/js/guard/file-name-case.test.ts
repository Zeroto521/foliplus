import { walkFiles } from "./kit/sourceScan.js";
// test/js/guard/file-name-case.test.ts — filenames by artifact role: production
// lower-camelCase, script tools kebab, guard subjects kebab, kit helpers
// lower-camel, ordinary tests mirror their production module. Every exception
// is enumerated below with its reason and a stale check; an unregistered
// name in any role is RED. This replaces the former blanket "kebab or camel"
// script rule and Pascal-only test rule with one style per role.
import { existsSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Vitest's module runner exposes a non-file import.meta.url, so the repo root
// comes from cwd (vitest always runs from the repo root).
const ROOT = process.cwd();
const JS_DIR = resolve(ROOT, "foliplus/js");
const SCRIPT_DIR = resolve(ROOT, "script");
const GUARD_DIR = resolve(ROOT, "test/js/guard");
const TEST_DIR = resolve(ROOT, "test/js");

const relOf = (file: string): string => relative(ROOT, file).split(sep).join("/");

const LOWER_CAMEL = /^[a-z][A-Za-z0-9]*$/;
const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const stemOf = (name: string, ext: string): string => name.slice(0, -ext.length);

/** Split a stem into dot segments and require EACH segment to satisfy the
 *  role predicate (aspect suffixes like `.render.test` segment-wise). */
const segmentsOk = (stem: string, ok: (seg: string) => boolean): boolean =>
  stem.split(".").every(seg => seg.length > 0 && ok(seg));

const isLowerCamelFile = (name: string): boolean =>
  LOWER_CAMEL.test(stemOf(name, ".ts"));
const isKebabTestFile = (name: string): boolean =>
  segmentsOk(stemOf(name, ".test.ts"), seg => KEBAB.test(seg));

// ── Registered exceptions (enumerated, reasoned, stale-checked) ──

/** Production role separations, not style exceptions: `index.ts` is the
 *  barrel convention at any depth. `config-schema.ts` and
 *  `runtime/_shared-registry.ts` are generated artifacts whose names are
 *  fixed by their producer chains (emit-config-schema.mjs; build.mjs +
 *  scan-registry's `_shared-registry.js` resolve) — hand-written modules
 *  stay lowerCamelCase, generated names are registered here exactly and
 *  may not be generalised to new hand-written files. */
const PROD_EXEMPT = new Set(["index.ts", "config-schema.ts", "_shared-registry.ts"]);

/** Legacy production PascalCase: renamed only when its owning tier moves. */
const PROD_LEGACY: Record<string, string> = {
  "foliplus/js/BaseControl.ts": "rename when the owning tier moves; no earlier card",
};

/** Script tools follow kebab-case with NO entry exceptions: single-token
 *  lowercase names (args/build/...) are ordinary kebab stems, and the one
 *  former lowerCamel entry was renamed (prettierConfig -> prettier-config).
 *  Tooling mirrors under test/js/script/ likewise carry no exceptions; the
 *  root-Makefile mirror keeps its subject's proper name (Makefile.test.ts). */

/** Ordinary-test legacy: a test of the legacy production module keeps its
 *  mirror's Pascal stem until the production rename lands. */
const TEST_LEGACY_MIRROR: Record<string, string> = {
  "test/js/BaseControl.test.ts":
    "mirrors foliplus/js/BaseControl.ts (registered legacy production name)",
};

/** Browser/snippet probe scripts are data artifacts, not modules: snake_case
 *  is their registered role here and they are out of the module-case scan. */
const PROBE_PREFIXES = ["test/js/browser/", "test/js/snippet/"];

const staleProblems = (
  table: Record<string, string>,
  stillViolates: (rel: string) => boolean,
): string[] =>
  Object.entries(table).flatMap(([rel, reason]) => {
    const issues: string[] = [];
    if (!existsSync(resolve(ROOT, rel))) {
      issues.push(`${rel}: stale entry, file is gone`);
    } else if (!stillViolates(rel)) {
      issues.push(`${rel}: no longer violates its role rule`);
    }
    if (reason.trim().length < 20) {
      issues.push(`${rel}: reason too thin to audit`);
    }
    return issues;
  });

describe("file-name case by role", () => {
  it("production modules use lower-camelCase filenames", () => {
    const files = [...walkFiles(JS_DIR, { extensions: [".ts"] })].map(relOf);
    expect(files.length, "production scan must not be empty").toBeGreaterThan(400);
    const bad = files.filter(rel => {
      const name = basename(rel);
      if (PROD_EXEMPT.has(name) || name.endsWith(".d.ts")) return false;
      return !isLowerCamelFile(name) && !(rel in PROD_LEGACY);
    });
    expect(
      bad,
      "production name must be lower-camelCase or a registered exemption",
    ).toEqual([]);
  });

  it("legacy production exemptions are still present and still violating", () => {
    expect(staleProblems(PROD_LEGACY, rel => !isLowerCamelFile(basename(rel)))).toEqual(
      [],
    );
  });

  it("script tools use kebab-case with no entry exceptions", () => {
    const files = [
      ...walkFiles(SCRIPT_DIR, { extensions: [".mjs", ".ts", ".cjs"] }),
    ].map(relOf);
    expect(files.length, "script scan must not be empty").toBeGreaterThan(40);
    const bad = files.filter(rel => {
      const name = basename(rel).replace(/\.(mjs|ts|cjs)$/, "");
      return !KEBAB.test(name);
    });
    expect(
      bad,
      "script tool name must be kebab-case (single lowercase tokens included)",
    ).toEqual([]);
  });

  it("guard root subjects use kebab-case test names", () => {
    const files = [...walkFiles(GUARD_DIR, { extensions: [".ts"] })]
      .map(relOf)
      .filter(rel => !rel.startsWith("test/js/guard/kit/") && rel.endsWith(".test.ts"));
    expect(files.length, "guard root scan must not be empty").toBeGreaterThan(100);
    const bad = files.filter(rel => !isKebabTestFile(basename(rel)));
    expect(
      bad,
      "guard-root test must be kebab-case (kit internals are lowerCamel)",
    ).toEqual([]);
  });

  it("guard kit helpers and their direct tests use lower-camelCase", () => {
    const files = [
      ...walkFiles(resolve(GUARD_DIR, "kit"), { extensions: [".ts"] }),
    ].map(relOf);
    expect(files.length, "kit scan must not be empty").toBeGreaterThan(20);
    const bad = files.filter(rel => {
      const name = basename(rel);
      if (name.endsWith(".d.ts")) return false;
      const stem = name.replace(/(\.test)?\.ts$/, "");
      return !segmentsOk(stem, seg => LOWER_CAMEL.test(seg));
    });
    expect(bad, "kit helper/test name must be lower-camelCase").toEqual([]);
  });

  it("script mirrors follow their script's kebab name", () => {
    const files = [
      ...walkFiles(resolve(TEST_DIR, "script"), { extensions: [".ts"] }),
    ].map(relOf);
    expect(files.length, "script-mirror scan must not be empty").toBeGreaterThan(40);
    const bad = files.filter(rel => {
      // The root-Makefile mirror carries its subject's proper name.
      if (rel === "test/js/script/Makefile.test.ts") return false;
      // Mirror stems strip the .test suffix the same way test-path-mirror
      // does; aspect segments after the FIRST dot-segment may be lowercase
      // words (scan/public/pin/cli/fixture), judged by the mirror rule.
      const stem = basename(rel).replace(/\.test\.ts$/, "");
      const [head, ...aspects] = stem.split(".");
      return !KEBAB.test(head) || aspects.some(seg => !/^[a-z][a-z0-9]*$/.test(seg));
    });
    expect(bad, "script mirror head segment must be kebab-case").toEqual([]);
  });

  it("ordinary tests and fixtures mirror lower-camelCase production stems", () => {
    const files = [...walkFiles(TEST_DIR, { extensions: [".ts"] })].map(relOf);
    expect(files.length, "test scan must not be empty").toBeGreaterThan(500);
    const bad = files.filter(rel => {
      if (rel.startsWith("test/js/script/") || rel.startsWith("test/js/guard/")) {
        return false;
      }
      if (PROBE_PREFIXES.some(prefix => rel.startsWith(prefix))) return false;
      const name = basename(rel);
      if (name.endsWith(".d.ts")) return false;
      if (rel in TEST_LEGACY_MIRROR) return false;
      const stem = name.replace(/(\.bench)?(\.test)?(\.fixture)?\.ts$/, "");
      return !segmentsOk(stem, seg => LOWER_CAMEL.test(seg));
    });
    expect(
      bad,
      "ordinary test and fixture stems must be lower-camelCase per segment",
    ).toEqual([]);
  });

  it("ordinary-test legacy mirror entry is present and its production legacy stands", () => {
    // Stale = the test file is gone, or its mirrored production legacy entry
    // is gone (renaming production retires both registrations together).
    const problems = Object.keys(TEST_LEGACY_MIRROR).flatMap(rel => {
      const issues: string[] = [];
      if (!existsSync(resolve(ROOT, rel))) {
        issues.push(`${rel}: stale entry, file is gone`);
      }
      const mirrored = rel
        .replace(/^test\/js\//, "foliplus/js/")
        .replace(/\.test\.ts$/, ".ts");
      if (!(mirrored in PROD_LEGACY)) {
        issues.push(`${rel}: mirrored production legacy ${mirrored} is not registered`);
      }
      return issues;
    });
    expect(problems).toEqual([]);
  });

  it("the role predicates reject the shapes they exist to catch", () => {
    expect(KEBAB.test("bad_name")).toBe(false);
    expect(KEBAB.test("BadName")).toBe(false);
    expect(KEBAB.test("foo--bar")).toBe(false);
    expect(KEBAB.test("fooBar-baz")).toBe(false);
    expect(LOWER_CAMEL.test("foo-bar")).toBe(false);
    expect(LOWER_CAMEL.test("FooBar")).toBe(false);
    expect(isKebabTestFile("twinLiteralSync.test.ts")).toBe(false);
    expect(isKebabTestFile("twin-literal-sync.test.ts")).toBe(true);
    expect(isLowerCamelFile("configFixture.ts")).toBe(true);
    expect(isLowerCamelFile("config-fixture.ts")).toBe(false);
  });
});
