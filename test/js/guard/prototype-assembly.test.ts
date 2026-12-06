// test/js/guard/prototype-assembly — prototype methods come from explicit class bodies, not Object.assign.
//
// Object.assign(SomeClass.prototype, table) installs methods that the class
// body cannot see: typecheck misses a missing or misnamed delegate, instance
// spies still pass, and the class reads as empty while a table silently
// overrides it. HeatmapManager paid exactly that debt in Batch A/B; this guard
// keeps a second prototype table from appearing anywhere in foliplus/js.
//
// Exactly one assembly shape is sanctioned:
//   - defineControl (core/lifecycle/defineControl.ts) is the control factory:
//     its `methods` argument and its DOM/destroy wiring are the documented
//     prototype extension point, so its three assigns are CONTROLLED assembly,
//     pinned by count so a silent growth still trips the guard.
// ExportManager's table was the second shape; B4 replaced it with explicit
// class delegates, so a new assign there is an ordinary violation now.
// Instance binding (Object.assign(this, {...}) in controllers) is out of scope:
// it mutates one instance, not the class shape.
//
// Known limits: this is an anti-regression scan, not an adversarial one. The
// direct forms below (identifier.prototype, a prototype alias declared in the
// same file, element access, a cast first argument) are detected;
// Object.defineProperties, Reflect.set and a prototype reached through an
// object field stay review-only. A reviewer still owns those shapes.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");

interface ControlledAssembly {
  /** Repo-relative path. */
  file: string;
  /** The sanctioned assembly must stay exactly this many assigns. */
  count: number;
  reason: string;
}

/** Prototype assembly that is a designed factory contract, not migration debt. */
const CONTROLLED_ASSEMBLY: ControlledAssembly[] = [
  {
    file: "foliplus/js/core/lifecycle/defineControl.ts",
    count: 3,
    reason:
      "defineControl is the control factory: its methods/DOM/destroy assigns are the documented prototype extension point",
  },
];

/** Prototype assembly still allowed as named debt, each with its removal condition. */
const ALLOWLIST: ControlledAssembly[] = [];

/** A `declare` field is a promise the constructor must keep: it typechecks
 *  while nothing assigns it at runtime, so a class member can exist only on
 *  paper. The check is on the exact field NAMES, not on a type shape - an alias
 *  such as `declare run: Debounced` is as much a placeholder as an inline
 *  function type. Scoped to the Heatmap manager where the prototype table
 *  lived; every survivor below is constructor-assigned, and a missing name is
 *  stale and RED. */
const DECLARE_SCOPE = "foliplus/js/control/HeatmapControl/manager";
type DeclareAllowance = {
  file: string;
  names: readonly string[];
  reason: string;
};
const DECLARE_ALLOWED: DeclareAllowance[] = [
  {
    file: "foliplus/js/control/HeatmapControl/manager/core.ts",
    names: [
      "events",
      "declaredLayer",
      "declaredField",
      "declarationWarned",
      "styleProvider",
      "styleApply",
      "overlay",
      "ui",
      "cachedPoints",
      "cachedFeatures",
      "cachedBins",
      "cachedAgg",
      "cachedLabelStyle",
      "cachedSnapshot",
      "cachedSnapshotLayerId",
      "filterStore",
      "filterHost",
      "declaredFilter",
      "declaredFilterInvalid",
      "renderAll",
      "hasScanned",
      "mapCleanup",
      "onZoomEnd",
      "onLayerChange",
      "onSourceContentChange",
      "removeLayerChangeListener",
      "viewVersion",
      "removeViewChangeListener",
      "removeLayerDeletedListener",
      "removeContentChangeListener",
      "removeExportListener",
      "persist",
    ],
    reason:
      "constructor-assigned state, delegates and teardown hooks; a new declare field must be reviewed here",
  },
];

const listTs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listTs(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

const lineOf = (src: string, pos: number): number =>
  src.slice(0, pos).split("\n").length;

/** Identifiers bound to a prototype in one source text: `const P = X.prototype`.
 *  An alias is still a class-shape write, so the scan follows one hop. */
const prototypeAliases = (sf: ts.SourceFile): Set<string> => {
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isPropertyAccessExpression(node.initializer) &&
      node.initializer.name.text === "prototype"
    ) {
      aliases.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return aliases;
};

/** Strip the wrappers a first argument can carry: `(Foo.prototype)` and
 *  `Foo.prototype as any`. */
const unwrapArg = (arg: ts.Expression): ts.Expression => {
  let node = arg;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  ) {
    node = node.expression;
  }
  return node;
};

/** Object.assign(<X>.prototype, ...) calls in one source text, as line numbers. */
const prototypeAssigns = (src: string, fileName = "source.ts"): number[] => {
  // Parsing every file is the dominant cost; a file without the call head
  // cannot contain the call, so the AST walk only sees a handful of files.
  if (!/Object\s*\.\s*assign/.test(src)) return [];
  const sf = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const aliases = prototypeAliases(sf);
  const hits: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isAssign =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "Object" &&
        callee.name.text === "assign";
      const arg = node.arguments[0] && unwrapArg(node.arguments[0]);
      const isPrototype =
        arg !== undefined &&
        ((ts.isPropertyAccessExpression(arg) && arg.name.text === "prototype") ||
          (ts.isElementAccessExpression(arg) &&
            ts.isStringLiteral(arg.argumentExpression) &&
            arg.argumentExpression.text === "prototype") ||
          (ts.isIdentifier(arg) && aliases.has(arg.text)));
      if (isAssign && isPrototype) {
        hits.push(lineOf(src, node.getStart(sf)));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** Function-typed `declare` property declarations, as line numbers. Scoped by
 *  the caller to the Heatmap manager: a declare field that never receives an
 *  assignment is a method that exists only in the type system. */
const declareFields = (
  src: string,
  fileName = "source.ts",
): { line: number; name: string }[] => {
  if (!/\bdeclare\s+[A-Za-z_$][\w$]*\s*[:(]/.test(src)) return [];
  const sf = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const hits: { line: number; name: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyDeclaration(node) &&
      node.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword) &&
      ts.isIdentifier(node.name)
    ) {
      hits.push({ line: lineOf(src, node.getStart(sf)), name: node.name.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

interface Finding {
  file: string;
  line: number;
}

const scan = (sources: Record<string, string> = {}): Finding[] => {
  const found: Finding[] = [];
  for (const file of listTs(JS_ROOT)) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const src = sources[rel] ?? readFileSync(file, "utf8");
    for (const line of prototypeAssigns(src, file)) {
      found.push({ file: rel, line });
    }
  }
  return found;
};

const grouped = (findings: Finding[]): Map<string, number> => {
  const out = new Map<string, number>();
  for (const f of findings) out.set(f.file, (out.get(f.file) ?? 0) + 1);
  return out;
};

const violations = (sources: Record<string, string> = {}): string[] => {
  const found = scan(sources);
  const counts = grouped(found);
  const out: string[] = [];
  for (const [file, count] of counts) {
    const controlled = CONTROLLED_ASSEMBLY.find(entry => entry.file === file);
    const allowed = ALLOWLIST.find(entry => entry.file === file);
    if (controlled) {
      if (count !== controlled.count) {
        out.push(
          `${file}: controlled assembly count changed to ${count} (pinned ${controlled.count}): ${controlled.reason}`,
        );
      }
      continue;
    }
    if (allowed) {
      if (count !== allowed.count) {
        out.push(
          `${file}: allowlisted assembly count changed to ${count} (pinned ${allowed.count}): ${allowed.reason}`,
        );
      }
      continue;
    }
    for (const finding of found.filter(f => f.file === file)) {
      out.push(`${file}:${finding.line}: Object.assign onto a prototype`);
    }
  }
  for (const entry of [...CONTROLLED_ASSEMBLY, ...ALLOWLIST]) {
    if (!counts.has(entry.file)) {
      out.push(
        `${entry.file}: expected assembly entry is stale (no Object.assign prototype build): ${entry.reason}`,
      );
    }
  }
  const declareSeen = new Set<string>();
  for (const file of listTs(resolve(ROOT, DECLARE_SCOPE))) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const fields = declareFields(sources[rel] ?? readFileSync(file, "utf8"), file);
    if (fields.length === 0) continue;
    declareSeen.add(rel);
    const entry = DECLARE_ALLOWED.find(e => e.file === rel);
    if (!entry) {
      for (const field of fields) {
        out.push(`${rel}:${field.line}: ${field.name}: unreviewed declare field`);
      }
      continue;
    }
    for (const field of fields) {
      if (!entry.names.includes(field.name)) {
        out.push(
          `${rel}:${field.line}: ${field.name}: declare field not in the pinned set`,
        );
      }
    }
    for (const name of entry.names) {
      if (!fields.some(field => field.name === name)) {
        out.push(`${rel}: stale declare allowance for ${name}`);
      }
    }
  }
  for (const entry of DECLARE_ALLOWED) {
    if (!declareSeen.has(entry.file)) {
      out.push(`${entry.file}: expected declare entry is stale (no declare fields)`);
    }
  }
  return out;
};

describe("prototype assembly guard", () => {
  it("no unsanctioned Object.assign prototype build in foliplus/js", () => {
    expect(listTs(JS_ROOT).length).toBeGreaterThan(100);
    // Anti-vacuous: the one sanctioned file must still be found by the scan.
    const found = scan();
    expect(found).toHaveLength(3);
    expect(violations()).toEqual([]);
  });

  it("a new Object.assign prototype build in an ordinary file is RED", () => {
    const rogue = [
      "class RougeManager {}",
      "const table = { run: () => undefined };",
      "Object.assign(RougeManager.prototype, table);",
    ].join("\n");
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/core.ts": rogue,
      }).some(v => v.includes("Object.assign onto a prototype")),
    ).toBe(true);
  });

  it("comment-only mentions and instance binding are GREEN", () => {
    const benign = [
      "// Object.assign(HeatmapManager.prototype, table);",
      "const copy = Object.assign({}, state);",
      "Object.assign(this, { bound: () => undefined });",
    ].join("\n");
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/composition.ts": benign,
      }),
    ).toEqual([]);
  });

  it("growth inside the controlled defineControl assembly is RED", () => {
    const grown = [
      "const Control = class {};",
      "const methods = {};",
      "Object.assign(Control.prototype, methods);",
      "Object.assign(Control.prototype, { a() {} });",
      "Object.assign(Control.prototype, { b() {} });",
      "Object.assign(Control.prototype, { c() {} });",
    ].join("\n");
    expect(
      violations({ "foliplus/js/core/lifecycle/defineControl.ts": grown }).some(v =>
        v.includes("controlled assembly count changed"),
      ),
    ).toBe(true);
  });

  it("an unreviewed declare field is RED whatever its type spelling", () => {
    for (const rogue of [
      "class Extra { declare run: () => void; }",
      "class Extra { declare run: Debounced; }",
      "class Extra { declare run: Set<string>; }",
    ]) {
      expect(
        violations({
          "foliplus/js/control/HeatmapControl/manager/composition.ts": rogue,
        }).some(v => v.includes("unreviewed declare field")),
      ).toBe(true);
    }
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/core.ts":
          "class HeatmapManager { declare run: () => void; }",
      }).some(v => v.includes("declare field not in the pinned set")),
    ).toBe(true);
  });

  it("the declare allowance is stale when core.ts loses a pinned field", () => {
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/core.ts": "class HeatmapManager {}",
      }).some(v => v.includes("expected declare entry is stale")),
    ).toBe(true);
  });

  it("a prototype alias or element access does not hide an assembly", () => {
    const aliased = [
      "class AliasManager {}",
      "const P = AliasManager.prototype;",
      "Object.assign(P, { run: () => undefined });",
      'Object.assign(AliasManager["prototype"], { stop: () => undefined });',
    ].join("\n");
    const hits = violations({
      "foliplus/js/control/HeatmapControl/manager/composition.ts": aliased,
    });
    expect(hits.filter(v => v.includes("Object.assign onto a prototype"))).toHaveLength(
      2,
    );
  });

  it("a string mention of the call is GREEN", () => {
    const quoted = 'const note = "Object.assign(HeatmapManager.prototype, table);";';
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/composition.ts": quoted,
      }),
    ).toEqual([]);
  });

  it("the former ExportManager assembly is an ordinary violation now", () => {
    const rogue = [
      "const cropMethods = {};",
      "Object.assign(ExportManager.prototype, cropMethods);",
    ].join("\n");
    expect(
      violations({ "foliplus/js/control/ExportControl/manager.ts": rogue }).some(v =>
        v.includes("Object.assign onto a prototype"),
      ),
    ).toBe(true);
  });
});
