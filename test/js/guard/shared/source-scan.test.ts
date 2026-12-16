// test/js/guard/shared/source-scan — the one production tree walk every repo-wide guard reuses.
import {
  childDirectoryNames,
  stripComments,
  walkFiles,
  walkProductionTs,
} from "./source-scan.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectSources } from "#script/check/source-scan.mjs";

const ROOT = process.cwd();

/** Guards that scan the whole production TS tree; each must share the walker
 *  instead of re-implementing its own readdir recursion. The list is the exact
 *  set of walkProductionTs consumers: a new consumer must be added here, and a
 *  dropped one leaves a stale entry. Narrower guards may legitimately walk
 *  their own scope and stay off this list. */
const SHARED_WALK_GUARDS = [
  "test/js/guard/assignment-schema.test.ts",
  "test/js/guard/dimension-registry.test.ts",
  "test/js/guard/layerdoc-single-record.test.ts",
  "test/js/guard/query-api-facade.test.ts",
  "test/js/guard/storage-key-scope.test.ts",
  "test/js/guard/storage-key-vocabulary.test.ts",
  "test/js/guard/viewChangeHint.test.ts",
] as const;

/** Guards migrated off a hand-rolled readdir recursion / comment stripper.
 *  Each must keep importing the shared scanner and keep no local copy. */
const SHARED_SCANNER_GUARDS = [
  "test/js/guard/config-contract-keys.test.ts",
  "test/js/guard/config-default-fallback.test.ts",
  "test/js/guard/config-entry-contract.test.ts",
  "test/js/guard/config-narrowing.test.ts",
  "test/js/guard/fold-store-accessor.test.ts",
  "test/js/guard/heatmap-starting-selection.test.ts",
  "test/js/guard/data-attribute-contract.test.ts",
  "test/js/guard/filter-doc-boundary.test.ts",
  "test/js/guard/filter-predicate-cache.test.ts",
  "test/js/guard/filter-write-frame.test.ts",
  "test/js/guard/finite-predicate-single-source.test.ts",
  "test/js/guard/option-row-a11y.test.ts",
  "test/js/guard/panel-rank-single-source.test.ts",
  "test/js/guard/query-api-facade.test.ts",
  "test/js/guard/rail-vocabulary.test.ts",
  "test/js/guard/select-write-single-source.test.ts",
  "test/js/guard/trigger-a11y.test.ts",
] as const;

describe("shared production tree walk", () => {
  it("covers production .ts and skips only registered stubs and declarations", () => {
    const jsRoot = resolve(ROOT, "foliplus", "js");
    const files = walkProductionTs(jsRoot).map(f => f.replace(/\\/g, "/"));
    expect(files.length).toBeGreaterThan(300);
    for (const file of files) {
      expect(file.endsWith(".ts")).toBe(true);
      expect(file.endsWith(".d.ts")).toBe(false);
      expect(file.endsWith("/_shared-registry.ts")).toBe(false);
    }
    // A directory NAMED runtime/ or type/ is not a build output: core/layer/
    // runtime is real production code, and so is the shared runtime entry.
    for (const real of [
      "core/layer/runtime/type.ts",
      "core/layer/runtime/traverse.ts",
      "runtime/index.ts",
    ]) {
      expect(files).toContain(join(jsRoot, real).replace(/\\/g, "/"));
    }
    // Nothing else is dropped: the walk is every .ts minus declarations and
    // the registered stub. A new dir-name skip would fail this equality.
    const all = collectSources(jsRoot, { suffixes: [".ts"] }).map(f =>
      f.replace(/\\/g, "/"),
    );
    expect(files).toEqual(
      all.filter(f => !f.endsWith(".d.ts") && !f.endsWith("/_shared-registry.ts")),
    );
  });

  it("scans a runtime/ directory that is not generated (injected violation)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "foliplus-walk-"));
    try {
      mkdirSync(join(tmp, "core/layer/runtime"), { recursive: true });
      writeFileSync(
        join(tmp, "core/layer/runtime/rogue.ts"),
        'const assignment = "user";\n',
      );
      mkdirSync(join(tmp, "runtime"), { recursive: true });
      writeFileSync(
        join(tmp, "runtime/_shared-registry.ts"),
        "// Auto-generated stub\n",
      );
      mkdirSync(join(tmp, "type"), { recursive: true });
      writeFileSync(join(tmp, "type/global.d.ts"), "declare const x: number;\n");
      const files = walkProductionTs(tmp).map(f =>
        relative(tmp, f).replace(/\\/g, "/"),
      );
      expect(files).toContain("core/layer/runtime/rogue.ts");
      expect(files).not.toContain("runtime/_shared-registry.ts");
      expect(files).not.toContain("type/global.d.ts");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps every production-tree guard on the shared walker", () => {
    for (const rel of SHARED_WALK_GUARDS) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} must import walkProductionTs`).toContain("walkProductionTs");
      expect(src, `${rel} must not keep a local walkTs copy`).not.toMatch(
        /(?:const|function)\s+walkTs\b/,
      );
    }
  });

  it("keeps migrated guards on the shared scanner", () => {
    // The exact current set: adding or retiring a guard updates this list, so a
    // swap that keeps the count cannot pass. Anti-vacuous: the list cannot be
    // empty and every pinned path must exist on disk.
    expect(SHARED_SCANNER_GUARDS.length).toBeGreaterThan(0);
    expect([...SHARED_SCANNER_GUARDS].sort()).toEqual(
      [
        "test/js/guard/config-contract-keys.test.ts",
        "test/js/guard/config-default-fallback.test.ts",
        "test/js/guard/config-entry-contract.test.ts",
        "test/js/guard/config-narrowing.test.ts",
        "test/js/guard/data-attribute-contract.test.ts",
        "test/js/guard/filter-doc-boundary.test.ts",
        "test/js/guard/filter-predicate-cache.test.ts",
        "test/js/guard/filter-write-frame.test.ts",
        "test/js/guard/finite-predicate-single-source.test.ts",
        "test/js/guard/fold-store-accessor.test.ts",
        "test/js/guard/heatmap-starting-selection.test.ts",
        "test/js/guard/option-row-a11y.test.ts",
        "test/js/guard/panel-rank-single-source.test.ts",
        "test/js/guard/query-api-facade.test.ts",
        "test/js/guard/rail-vocabulary.test.ts",
        "test/js/guard/select-write-single-source.test.ts",
        "test/js/guard/trigger-a11y.test.ts",
      ].sort(),
    );
    for (const rel of SHARED_SCANNER_GUARDS) {
      expect(existsSync(resolve(ROOT, rel)), `${rel} must exist`).toBe(true);
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} must import shared/source-scan`).toMatch(
        /shared\/source-scan\.js/,
      );
      expect(src, `${rel} must not keep a local readdir walk`).not.toMatch(
        /\breaddirSync\b/,
      );
      expect(src, `${rel} must not keep a local stripComments`).not.toMatch(
        /(?:const|function)\s+stripComments\b/,
      );
    }
  });

  it("keeps the underscore guard on the one mjs scanner", () => {
    const src = readFileSync(
      resolve(ROOT, "test/js/guard/underscore-prefix.test.ts"),
      "utf8",
    );
    expect(src).toMatch(/from "#script\/check\/underscore-prefix-scan\.mjs"/);
    expect(src).not.toMatch(/const FORBIDDEN/);
    expect(src).not.toMatch(/\breaddirSync\b/);
  });

  it("strips comments without swallowing string content", () => {
    const src = 'const url = "http://x"; // trailing\nconst n = 1;';
    const code = stripComments(src);
    expect(code).toContain('"http://x"');
    expect(code).not.toContain("trailing");
    expect(code.split("\n")).toHaveLength(2);
    expect(stripComments("const x = /* c */ 1;")).toMatch(/^const x =\s+1;$/);
  });

  it("lists a directory's direct child directories once, sorted", () => {
    const tmp = mkdtempSync(join(tmpdir(), "foliplus-dirs-"));
    try {
      mkdirSync(join(tmp, "b"));
      mkdirSync(join(tmp, "a"));
      writeFileSync(join(tmp, "file.ts"), "");
      expect(childDirectoryNames(tmp)).toEqual(["a", "b"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("walks a narrow tree with an extension filter", () => {
    const files = [
      ...walkFiles(resolve(ROOT, "test/js/guard/shared"), { extensions: [".ts"] }),
    ];
    expect(files.some(f => f.endsWith("source-scan.ts"))).toBe(true);
    expect(files.every(f => f.endsWith(".ts"))).toBe(true);
  });
});
