// test/js/guard/module-top-declarations — module-level data constants stay before the first function/class.
//
// A module-level `const`/`let`/`var` whose value is NOT a function lives as long
// as the module (page or control instance) and shapes the module's surface:
// a reader should see the data first, then the code that uses it. Declaring
// such a constant after the first top-level `function`/`class` buries it under
// implementation and invites a second source for the same fact. The rule is
// therefore one sentence: a module-level data declaration must precede the
// first top-level function/class declaration.
//
// A function-valued initializer (`const f = (...) =>`, `const f = function ()`,
// an async or generic-arrow form) is a function declaration in const shape,
// not a module-level data constant: it is exempt and may sit anywhere. A
// factory call that produces a module export (`defineControl(...)`, `perMap(...)`)
// or an object/array literal is a data VALUE and stays subject to the rule.
//
// The one structural exception is a constant that must eagerly evaluate a
// symbol declared below it: a class instantiation at module bootstrap
// (`new HeatmapControl(...)`), a page-scope singleton (`new GeocodeRuntime()`),
// or a container whose `perMap` options eagerly reference a later const arrow
// (`onUnload: destroyManager`). Those are allowlisted one by one with a reason
// and a stale assertion; a new late data constant is RED.
import { sourceFile } from "./kit/ast.js";
import { walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { collectSources } from "#script/check/source-scan.mjs";

const REPO = process.cwd();

/** Every scanned source: the shared production TS walk plus the `.mjs` tool and
 *  config trees, so the guard's "which files count" matches the rule exactly. */
const scannedFiles = (): string[] => [
  ...walkProductionTs(join(REPO, "foliplus/js")),
  ...collectSources(join(REPO, "script"), { suffixes: [".mjs"] }),
  ...collectSources(join(REPO, "config"), { suffixes: [".mjs"] }),
];

/** A function value in const shape: arrow, function expression, or the
 *  generic/async variants (both are ArrowFunction nodes in the AST). */
const isFunctionValue = (init: ts.Expression | undefined): boolean => {
  if (!init) return false;
  return ts.isArrowFunction(init) || ts.isFunctionExpression(init);
};

type Hit = { readonly name: string; readonly line: number };

/** One file's module-level data declarations after its first top-level
 *  function/class declaration. Pure over its input, so an injected source
 *  proves each RED. A const-arrow is a function value, not a declaration, so it
 *  does not set the boundary: the boundary is the first `function`/`class`
 *  keyword declaration, exactly as the rule states. */
const scanSource = (file: string, src: string): Hit[] => {
  const sf = sourceFile(file, src);
  let firstCodeIndex = -1;
  for (let i = 0; i < sf.statements.length; i += 1) {
    const stmt = sf.statements[i];
    if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      firstCodeIndex = i;
      break;
    }
  }
  if (firstCodeIndex < 0) return [];
  const hits: Hit[] = [];
  for (let i = firstCodeIndex + 1; i < sf.statements.length; i += 1) {
    const stmt = sf.statements[i];
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) continue;
      if (isFunctionValue(decl.initializer)) continue;
      const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
      hits.push({ name: decl.name.text, line });
    }
  }
  return hits;
};

type Allowance = {
  readonly file: string;
  readonly name: string;
  readonly reason: string;
};

/** Reviewed late data constants that must follow a symbol declared below them.
 *  Exact file + name: a stale entry is a failure, and a second declaration with
 *  the same name in the same file is the same reviewed case. */
const ALLOWED: readonly Allowance[] = [
  {
    file: "foliplus/js/control/HeatmapControl/index.ts",
    name: "heatmapCtrl",
    reason:
      "control bootstrap: the module eagerly instantiates the control class and adds it to the map (:226); it must follow the HeatmapControl class it constructs, so it cannot precede the module's first class",
  },
  {
    file: "foliplus/js/core/geocode/runtime.ts",
    name: "defaultGeocodeRuntime",
    reason:
      "page/Figure-scope singleton runtime, eagerly constructed after the GeocodeRuntime class (:96); it must follow the class it instantiates",
  },
  {
    file: "foliplus/js/core/overlay/hint.ts",
    name: "hintMounts",
    reason:
      "per-map hint slot whose onUnload option eagerly references destroyManager (defined below) and whose factory reads validatedHintApi; the binding stays after the helpers it wires, so it cannot precede the module's first function",
  },
];

const keyOf = (entry: { file: string; name: string }): string =>
  `${entry.file}\u0000${entry.name}`;

/** The problems: unallowed late data constants, plus stale allowlist entries. */
const moduleTopProblems = (
  files: readonly { file: string; hits: Hit[] }[],
  allowed: readonly Allowance[] = ALLOWED,
): string[] => {
  const allowedKeys = new Set(allowed.map(keyOf));
  const problems: string[] = [];
  for (const { file, hits } of files) {
    for (const hit of hits) {
      if (allowedKeys.has(keyOf({ file, name: hit.name }))) continue;
      problems.push(
        `${file}:${hit.line} declares module-level data ${hit.name} after the first function/class; move it above the module's first function/class or allowlist it with a reason`,
      );
    }
  }
  const hitKeys = new Set(
    files.flatMap(({ file, hits }) => hits.map(hit => keyOf({ file, name: hit.name }))),
  );
  for (const entry of allowed) {
    if (entry.reason.trim().length === 0) {
      problems.push(`${entry.file}: ${entry.name} has no reason`);
    }
    if (!hitKeys.has(keyOf(entry))) {
      problems.push(
        `${entry.file}: stale allowance for ${entry.name} - the late declaration is gone, delete the entry`,
      );
    }
  }
  return problems;
};

describe("module-level data declarations stay before the first function/class", () => {
  it("scans the real tree with no unallowed late data constant", () => {
    const files = scannedFiles().map(file => {
      const rel = relative(REPO, file).replaceAll("\\", "/");
      return { file: rel, hits: scanSource(rel, readFileSync(file, "utf8")) };
    });
    // Anti-vacuous: the walk really saw the trees, and the only late data
    // constants left are the reviewed ones the allowlist excuses.
    expect(files.length).toBeGreaterThan(500);
    expect(files.flatMap(f => f.hits)).toHaveLength(ALLOWED.length);
    expect(moduleTopProblems(files)).toEqual([]);
  });

  it("turns RED on a data constant declared after a function", () => {
    const files = [
      {
        file: "probe.ts",
        hits: scanSource(
          "probe.ts",
          `const early = 1;
           function helper() { return early; }
           const late = 2;`,
        ),
      },
    ];
    expect(moduleTopProblems(files, [])).toHaveLength(1);
    expect(moduleTopProblems(files, [])[0]).toContain("probe.ts");
    expect(moduleTopProblems(files, [])[0]).toContain("late");
  });

  it("does not flag a function-valued const after a function", () => {
    const files = [
      {
        file: "probe.ts",
        hits: scanSource(
          "probe.ts",
          `function helper() { return 1; }
           const callback = () => helper();
           const anon = function () { return 2; };
           const async = async () => 3;`,
        ),
      },
    ];
    expect(moduleTopProblems(files, [])).toEqual([]);
  });

  it("does not flag a data constant before the first function", () => {
    const files = [
      {
        file: "probe.ts",
        hits: scanSource(
          "probe.ts",
          `const DATA = 1;
           const log = createLogger("x");
           const table = { a: 1 };
           function helper() { return DATA; }`,
        ),
      },
    ];
    expect(moduleTopProblems(files, [])).toEqual([]);
  });

  it("turns RED on a class instantiation after its class unless allowlisted", () => {
    const src = `class Control { build() {} }
       const instance = new Control();`;
    const unallowed = [{ file: "probe.ts", hits: scanSource("probe.ts", src) }];
    expect(moduleTopProblems(unallowed, [])).toHaveLength(1);
    const allowed = [{ file: "probe.ts", hits: scanSource("probe.ts", src) }];
    expect(
      moduleTopProblems(allowed, [
        { file: "probe.ts", name: "instance", reason: "probe: class bootstrap" },
      ]),
    ).toEqual([]);
  });

  it("turns RED on a stale allowance", () => {
    const files = [{ file: "probe.ts", hits: [] }];
    expect(
      moduleTopProblems(files, [
        { file: "probe.ts", name: "gone", reason: "injected stale row" },
      ]),
    ).toEqual([expect.stringContaining("stale allowance")]);
  });

  it("turns RED on an allowance without a reason", () => {
    const files = [
      {
        file: "probe.ts",
        hits: scanSource(
          "probe.ts",
          `class Control {}
           const instance = new Control();`,
        ),
      },
    ];
    expect(
      moduleTopProblems(files, [{ file: "probe.ts", name: "instance", reason: "" }]),
    ).toEqual([expect.stringContaining("has no reason")]);
  });
});
