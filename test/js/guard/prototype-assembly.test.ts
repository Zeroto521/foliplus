// test/js/guard/prototype-assembly — prototype methods come from explicit class bodies, not Object.assign.
//
// Object.assign(SomeClass.prototype, table) installs methods that the class
// body cannot see: typecheck misses a missing or misnamed delegate, instance
// spies still pass, and the class reads as empty while a table silently
// overrides it. HeatmapManager paid exactly that debt in Batch A/B; this guard
// keeps a second prototype table from appearing anywhere in foliplus/js.
//
// Exactly two assembly shapes are sanctioned:
//   - defineControl (core/lifecycle/defineControl.ts) is the control factory:
//     its `methods` argument and its DOM/destroy wiring are the documented
//     prototype extension point, so its three assigns are CONTROLLED assembly,
//     pinned by count so a silent growth still trips the guard;
//   - ExportManager (control/ExportControl/manager.ts) is known debt: the
//     allowlist entry names its removal condition (B4 makes those methods
//     explicit class delegates). A stale entry is RED.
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
const ALLOWLIST: ControlledAssembly[] = [
  {
    file: "foliplus/js/control/ExportControl/manager.ts",
    count: 1,
    reason:
      "B4 removal condition: delete this entry when the crop/persistence/session tables become explicit class delegates",
  },
];

/** Method-shaped `declare` fields are placeholders: they typecheck while
 *  nothing assigns them at runtime, so a class member can exist only on paper.
 *  Scoped to the Heatmap manager where the prototype table lived; each survivor
 *  is a real constructor-assigned delegate, pinned by count with a stale check. */
const DECLARE_SCOPE = "foliplus/js/control/HeatmapControl/manager";
const DECLARE_ALLOWED: ControlledAssembly[] = [
  {
    file: "foliplus/js/control/HeatmapControl/manager/core.ts",
    count: 8,
    reason:
      "constructor-assigned delegates and cleanup hooks (styleProvider/styleApply plus map/listener teardown), typed in manager/type.ts or assigned in the constructor, not prototype placeholders",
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
const declarePlaceholders = (src: string, fileName = "source.ts"): number[] => {
  if (!/\bdeclare\s+[A-Za-z_$][\w$]*\s*:\s*\(/.test(src)) return [];
  const sf = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const hits: number[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyDeclaration(node) &&
      node.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword) &&
      node.type !== undefined &&
      ts.isFunctionTypeNode(node.type)
    ) {
      hits.push(lineOf(src, node.getStart(sf)));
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
  const declareCounts = new Map<string, number[]>();
  for (const file of listTs(resolve(ROOT, DECLARE_SCOPE))) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const lines = declarePlaceholders(sources[rel] ?? readFileSync(file, "utf8"), file);
    if (lines.length > 0) declareCounts.set(rel, lines);
  }
  for (const [rel, lines] of declareCounts) {
    const entry = DECLARE_ALLOWED.find(e => e.file === rel);
    if (!entry) {
      for (const line of lines) {
        out.push(`${rel}:${line}: method-shaped declare placeholder`);
      }
    } else if (lines.length !== entry.count) {
      out.push(
        `${rel}: declare placeholder count changed to ${lines.length} (pinned ${entry.count}): ${entry.reason}`,
      );
    }
  }
  for (const entry of DECLARE_ALLOWED) {
    if (!declareCounts.has(entry.file)) {
      out.push(
        `${entry.file}: expected declare placeholder entry is stale: ${entry.reason}`,
      );
    }
  }
  return out;
};

describe("prototype assembly guard", () => {
  it("no unsanctioned Object.assign prototype build in foliplus/js", () => {
    expect(listTs(JS_ROOT).length).toBeGreaterThan(100);
    // Anti-vacuous: the two sanctioned files must still be found by the scan.
    const found = scan();
    expect(found.length).toBeGreaterThanOrEqual(4);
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

  it("a method-shaped declare placeholder outside the pinned allowlist is RED", () => {
    const rogue = "class Extra { declare run: () => void; }";
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/composition.ts": rogue,
      }).some(v => v.includes("method-shaped declare placeholder")),
    ).toBe(true);
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/core.ts": rogue,
      }).some(v => v.includes("declare placeholder count changed")),
    ).toBe(true);
  });

  it("the declare allowlist entry is stale when core.ts loses its delegates", () => {
    expect(
      violations({
        "foliplus/js/control/HeatmapControl/manager/core.ts": "class HeatmapManager {}",
      }).some(v => v.includes("declare placeholder entry is stale")),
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

  it("the ExportManager allowlist entry is stale when its assign disappears", () => {
    const paid = "const cropMethods = {};\nexport { cropMethods };";
    expect(
      violations({ "foliplus/js/control/ExportControl/manager.ts": paid }).some(v =>
        v.includes("is stale"),
      ),
    ).toBe(true);
  });
});
