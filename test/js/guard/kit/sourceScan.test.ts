// test/js/guard/kit/sourceScan — the one production tree walk every repo-wide guard reuses.
import { sourceFile } from "./ast.js";
import {
  PARSER_EXCEPTIONS,
  SHAPE_EXCEPTIONS,
  SHARED_SHAPES,
  STRIPPER_EXCEPTIONS,
  bareParserCallSites,
  childDirectoryNames,
  deleteStyleStripperProblems,
  deleteStyleStrippers,
  jsRelativeSources,
  malformedShapeExceptions,
  maskComments,
  parserExceptionProblems,
  productionSources,
  shapeDeclarations,
  sourcesUnder,
  staleShapeExceptions,
  unownedShapeDeclarations,
  walkFiles,
  walkProductionTs,
} from "./sourceScan.js";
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
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { collectSources } from "#script/check/source-scan.mjs";

const ROOT = process.cwd();

/** Guards (and their kit helpers) that scan the whole production TS tree; each
 *  must share the walker instead of re-implementing its own readdir recursion.
 *  The list is the exact set of walkProductionTs consumers found recursively
 *  under test/js/guard: a new consumer (top-level or nested) must be added
 *  here, and a dropped one leaves a stale entry. Narrower guards may
 *  legitimately walk their own scope and stay off this list. */
const SHARED_WALK_GUARDS = [
  "test/js/guard/abbreviated-type-name.test.ts",
  "test/js/guard/asbuilt-claims.test.ts",
  "test/js/guard/assignment-schema.test.ts",
  "test/js/guard/control-logger-name.test.ts",
  "test/js/guard/dimension-registry.test.ts",
  "test/js/guard/event-payload-contract.test.ts",
  "test/js/guard/event-producer-boundary.test.ts",
  "test/js/guard/filter-source-unique.test.ts",
  "test/js/guard/geometry-predicate-single-source.test.ts",
  "test/js/guard/jinja-inert.test.ts",
  "test/js/guard/layer-children-order-param.test.ts",
  "test/js/guard/layerapi-facts-producer.test.ts",
  "test/js/guard/layerapi-privileged-face.test.ts",
  "test/js/guard/locale-injection.test.ts",
  "test/js/guard/module-strong-map.test.ts",
  "test/js/guard/module-top-declarations.test.ts",
  "test/js/guard/no-generic-logger-name.test.ts",
  "test/js/guard/persisted-state-ownership.test.ts",
  "test/js/guard/query-api-facade.test.ts",
  "test/js/guard/state-derived-event-emitter.test.ts",
  "test/js/guard/storage-key-scope.test.ts",
  "test/js/guard/storage-key-vocabulary.test.ts",
  "test/js/guard/throw-prefix.test.ts",
  "test/js/guard/view-change-hint.test.ts",
  "test/js/guard/visibility-aggregate-single-call.test.ts",
  "test/js/guard/kit/eventMatrix.ts",
  "test/js/guard/kit/sourceScan.test.ts",
] as const;

/** Whether one guard source consumes the shared production walker, under any
 *  local name: a named import of walkProductionTs (aliasing it is still a
 *  named import) or a namespace/property read of it. A literal substring test
 *  would miss `import { walkProductionTs as walkTree }` and
 *  `scan.walkProductionTs`. */
const importsProductionWalker = (source: string): boolean => {
  const sf = sourceFile("probe.ts", source);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isImportSpecifier(node) &&
      (node.propertyName ?? node.name).text === "walkProductionTs"
    ) {
      found = true;
      return;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "walkProductionTs"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

/** Every `.ts` file under a guard directory, recursively, as repo-relative
 *  forward-slash paths. A guard in a subdirectory (e.g. kit/) is still a
 *  guard: a top-level readdir let a nested consumer escape the list. */
const guardFiles = (dir: string, root: string): string[] =>
  [...walkFiles(dir, { extensions: [".ts"] })]
    .map(file => relative(root, file).replace(/\\/g, "/"))
    .sort();

/** The consumers of the shared walker under one guard directory, recursively. */
const productionWalkerConsumers = (dir: string, root = ROOT): string[] =>
  guardFiles(dir, root).filter(rel =>
    importsProductionWalker(readFileSync(resolve(root, rel), "utf8")),
  );

/** Guards migrated off a hand-rolled readdir recursion / comment stripper.
 *  Each must keep importing the shared scanner and keep no local copy. */
const SHARED_SCANNER_GUARDS = [
  "test/js/guard/config-contract-key.test.ts",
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
    // The list is the exact set, found recursively: a guard that starts
    // walking the tree directly is as much a drift as one that stops, and a
    // nested guard or a renamed import binding must not escape the list.
    const direct = productionWalkerConsumers(resolve(ROOT, "test/js/guard"));
    expect(direct.length).toBeGreaterThan(0);
    expect(direct, "the list must be the exact set of direct walkers").toEqual(
      [...SHARED_WALK_GUARDS].sort(),
    );
    for (const rel of SHARED_WALK_GUARDS) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} must import walkProductionTs`).toContain("walkProductionTs");
      expect(
        importsProductionWalker(src),
        `${rel} must consume walkProductionTs under its real name or an alias`,
      ).toBe(true);
      expect(src, `${rel} must not keep a local walkTs copy`).not.toMatch(
        /(?:const|function)\s+walkTs\b/,
      );
    }
  });

  it("detects a renamed walker binding and a nested guard, and ignores non-consumers", () => {
    // Hermetic fixture: a nested guard aliasing the walker, a nested kit
    // helper aliasing it through a namespace, and a nested guard that does not
    // use it at all. All three live under a subdirectory of the guard tree.
    const tmp = mkdtempSync(join(tmpdir(), "foliplus-walker-guards-"));
    try {
      mkdirSync(join(tmp, "nested"), { recursive: true });
      writeFileSync(
        join(tmp, "nested/aliased.test.ts"),
        'import { walkProductionTs as walkTree } from "../../kit/sourceScan.js";\nvoid walkTree;\n',
      );
      writeFileSync(
        join(tmp, "nested/helper.ts"),
        'import * as scan from "../../kit/sourceScan.js";\nvoid scan.walkProductionTs;\n',
      );
      writeFileSync(
        join(tmp, "nested/plain.test.ts"),
        'import { walkFiles } from "./kit/sourceScan.js";\nvoid walkFiles;\n',
      );
      expect(productionWalkerConsumers(tmp, tmp)).toEqual([
        "nested/aliased.test.ts",
        "nested/helper.ts",
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reads the production tree once and projects it without a second walk", () => {
    const first = productionSources(ROOT);
    expect(first.size).toBeGreaterThan(300);
    for (const file of first.keys()) {
      expect(file.startsWith("foliplus/js/")).toBe(true);
      expect(file.endsWith(".d.ts")).toBe(false);
    }
    // Same (root) -> same cached map, not a second read of the checkout.
    expect(productionSources(ROOT)).toBe(first);
    const moduleRelative = jsRelativeSources(ROOT);
    expect(moduleRelative.size).toBe(first.size);
    expect(moduleRelative.has("core/layer/runtime/layerRegistry.ts")).toBe(true);
    expect([...moduleRelative.keys()].some(key => key.startsWith("foliplus/"))).toBe(
      false,
    );
    const control = sourcesUnder(ROOT, "foliplus/js/control");
    expect(control.size).toBeGreaterThan(100);
    for (const file of control.keys()) {
      expect(file.startsWith("foliplus/js/control/")).toBe(true);
    }
  });

  it("keeps migrated guards on the shared scanner", () => {
    // The exact current set: adding or retiring a guard updates this list, so a
    // swap that keeps the count cannot pass. Anti-vacuous: the list cannot be
    // empty and every pinned path must exist on disk.
    expect(SHARED_SCANNER_GUARDS.length).toBeGreaterThan(0);
    expect([...SHARED_SCANNER_GUARDS].sort()).toEqual(
      [
        "test/js/guard/config-contract-key.test.ts",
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
      expect(src, `${rel} must import kit/sourceScan`).toMatch(/kit\/sourceScan\.js/);
      expect(src, `${rel} must not keep a local readdir walk`).not.toMatch(
        /\breaddirSync\b/,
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
    const code = maskComments(src);
    expect(code).toContain('"http://x"');
    expect(code).not.toContain("trailing");
    expect(code.split("\n")).toHaveLength(2);
    expect(maskComments("const x = /* c */ 1;")).toMatch(/^const x =\s+1;$/);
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
      ...walkFiles(resolve(ROOT, "test/js/guard/kit"), { extensions: [".ts"] }),
    ];
    expect(files.some(f => f.endsWith("sourceScan.ts"))).toBe(true);
    expect(files.every(f => f.endsWith(".ts"))).toBe(true);
  });
});

/** The real guard tree (every .ts, kit/ included) plus the script/check tests
 *  that carry their own readers, keyed repo-relative. The derived checks below
 *  read this instead of a hand-kept file list, so a new guard, a new kit
 *  module, or a fresh copy under test/js/script/check is scanned the moment it
 *  exists. The second root is the blind spot this upgrade closes: a reader
 *  copy there could never be seen by a scan rooted at test/js/guard alone. */
const guardTreeSources = (): Record<string, string> => {
  const roots = ["test/js/guard", "test/js/script"];
  const files = roots.flatMap(root => [
    ...walkFiles(resolve(ROOT, root), { extensions: [".ts"] }),
  ]);
  return Object.fromEntries(
    [...new Set(files.map(file => relative(ROOT, file).replace(/\\/g, "/")))].map(
      rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")],
    ),
  );
};

describe("shared shape ownership", () => {
  const sources = guardTreeSources();

  it("scans the whole guard tree, not a list", () => {
    // Anti-vacuous: the derived scan must see real files, and every shape must
    // be declared somewhere (its owner at minimum), otherwise "no offenders"
    // would only mean "nothing was read".
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(sources["test/js/guard/kit/sourceScan.ts"]).toBeDefined();
    const declared = new Set(shapeDeclarations(sources).map(d => d.shape));
    for (const { shape } of SHARED_SHAPES) {
      expect(declared.has(shape), `${shape} is declared nowhere`).toBe(true);
    }
  });

  it("keeps every shared shape on its one owner", () => {
    expect(unownedShapeDeclarations(sources)).toEqual([]);
  });

  it("keeps every exception a live declaration with a reason", () => {
    expect(staleShapeExceptions(sources)).toEqual([]);
    expect(malformedShapeExceptions(sources)).toEqual([]);
    for (const e of SHAPE_EXCEPTIONS) {
      expect(e.reason.trim().length, `${e.file} needs a reason`).toBeGreaterThan(20);
    }
  });

  it("turns RED on a re-added local copy and on a stale exception", () => {
    // Inject into an in-memory copy: the real tree is never written.
    const file = "test/js/guard/body-mount-guard.test.ts";
    const injected = `${sources[file]}\nconst productionSources = () => ({});\n`;
    expect(
      unownedShapeDeclarations({ ...sources, [file]: injected }).some(
        line => line.startsWith(`${file}:`) && line.includes("productionSources"),
      ),
    ).toBe(true);
    // An exception whose file no longer declares the shape must be reported,
    // so an exception cannot become a permanent pass.
    expect(
      staleShapeExceptions(sources, [
        { shape: "readTree", file: "test/js/guard/bare-timer.test.ts", reason: "x" },
      ]),
    ).toEqual([
      "test/js/guard/bare-timer.test.ts declares no readTree: exception is stale, delete it",
    ]);
  });

  it("keeps the guard tree on the one SourceFile constructor", () => {
    expect(bareParserCallSites(sources)).toEqual([]);
    expect(parserExceptionProblems(sources)).toEqual([]);
    // The exclusion for this file is narrow, not a hole: its only mention of
    // the API is the RED fixture string, and the AST check would not see a
    // string as a call anyway.
    const self = "test/js/guard/kit/sourceScan.test.ts";
    expect(sources[self]).toContain("ts.createSourceFile");
    // Every exception is a live decision: the list is non-empty and each entry
    // still names a file that constructs a parser.
    expect(PARSER_EXCEPTIONS.length).toBeGreaterThan(0);
    for (const e of PARSER_EXCEPTIONS) {
      expect(e.reason.trim().length, `${e.file} needs a reason`).toBeGreaterThan(20);
      expect(sources[e.file], `${e.file} must exist`).toBeDefined();
    }
  });

  it("turns RED on a new private parser", () => {
    const file = "test/js/guard/bare-timer.test.ts";
    const injected = `${sources[file]}\nconst sf = ts.createSourceFile("x.ts", "", ts.ScriptTarget.Latest, true);\n`;
    expect(
      bareParserCallSites({ ...sources, [file]: injected }).some(
        line => line.startsWith(`${file}:`) && line.includes("kit/ast"),
      ),
    ).toBe(true);
    // A comment or a fixture string that mentions the API is not a call.
    const comment = `${sources[file]}\n// ts.createSourceFile is gone\n`;
    const fixture = `${sources[file]}\nconst sample = "ts.createSourceFile(x)";\n`;
    expect(bareParserCallSites({ ...sources, [file]: comment })).toEqual([]);
    expect(bareParserCallSites({ ...sources, [file]: fixture })).toEqual([]);
  });

  it("keeps every comment stripper blanking, not deleting", () => {
    expect(deleteStyleStripperProblems(sources)).toEqual([]);
    expect(deleteStyleStrippers(sources).length).toBeGreaterThan(0);
    // The registered set is exactly the language specializations plus the
    // known-unmigrated copies: a new delete-style stripper is RED, and an
    // entry that stops hitting is stale.
    expect(STRIPPER_EXCEPTIONS.length).toBeGreaterThan(0);
    for (const e of STRIPPER_EXCEPTIONS) {
      expect(e.reason.trim().length, `${e.file} needs a reason`).toBeGreaterThan(20);
      expect(sources[e.file], `${e.file} must exist`).toBeDefined();
    }
  });

  it("turns RED on a delete-style stripper", () => {
    const file = "test/js/guard/bare-timer.test.ts";
    const injected = `${sources[file]}\nconst stripX = (s: string) => s.replace(/\\/\\*[\\s\\S]*?\\*\\//g, "");\n`;
    expect(
      deleteStyleStripperProblems({ ...sources, [file]: injected }).some(line =>
        line.startsWith(`${file}:`),
      ),
    ).toBe(true);
    // Blanking (spaces, newlines kept) is the accepted shape and stays green.
    const blanked = `${sources[file]}\nconst stripY = (s: string) => s.replace(/\\/\\*[\\s\\S]*?\\*\\//g, m => m.replace(/[^\\n]/g, " "));\n`;
    expect(deleteStyleStripperProblems({ ...sources, [file]: blanked })).toEqual([]);
  });
});
