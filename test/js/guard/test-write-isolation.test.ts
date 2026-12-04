// test/js/guard/test-write-isolation — a test may write only under a temp root, never the checkout.
//
// Guard files that inject fixtures by writing into the live checkout race every
// other guard that walks `foliplus/js` in parallel: the injected file shows up
// as an extra source file (assertion drift) or disappears between readdir and
// statSync/readFileSync (ENOENT/EPERM). crs-conversion-boundary's probe was the
// one live-tree write in the suite and caused exactly that flake.
//
// This guard parses the TypeScript AST (not a regex) and resolves every
// write/delete call's target expression through the file's lexical scope:
//   - a path rooted in `process.cwd()`, `resolve(".")`, `__dirname` or
//     `import.meta.url|dirname|filename` is INSIDE the checkout;
//   - `mkdtempSync(...)` produces a fresh, isolated directory;
//   - a bare `tmpdir()` root is the SHARED OS temp dir: it is accepted only
//     when the relative path carries a per-run dynamic segment (a template
//     interpolation, or a helper whose expression is dynamic), because a fixed
//     name such as `resolve(tmpdir(), "foliplus/js/x.ts")` collides with another
//     process/worktree. `tmpdir()` alone is never isolation;
//   - a `.foliplus` segment is the git-ignored scratch root (allowed).
// Resolution follows direct expressions, const/let aliases, later assignment
// (`x = ...`), object/array member reads, destructuring bindings, helper
// return values (`const make = () => ...; make()`) and aliases of the path
// builtins themselves. rename/copy/symlink/link write their SECOND argument,
// so that is the target scanned for those calls.
//
// Documented exemption surface (deliberate, so the guard cannot claim more than
// it sees): a value that only exists at runtime is opaque — a function
// parameter, a value returned by a function imported from another module, a
// computed index whose array is not a local literal (`list[unknownIndex]`),
// class getters/methods, and loop/comprehension variables. Writing through such
// a value is not flagged; the invariant is enforced on paths a test derives
// itself, which is how a live-tree fixture appears.
//
// The allowlist is empty and exact: the one grandfather (crs-conversion-
// boundary) is fixed, so a new live-tree write fails at review time instead of
// as a flake later.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const TEST_ROOT = join(REPO, "test", "js");

/** Calls whose target argument mutates the filesystem. */
const WRITE_CALLS = new Set([
  "writeFileSync",
  "appendFileSync",
  "writeFile",
  "appendFile",
  "unlinkSync",
  "unlink",
  "rmSync",
  "rm",
  "renameSync",
  "rename",
  "copyFileSync",
  "copyFile",
  "symlinkSync",
  "symlink",
  "linkSync",
  "link",
  "mkdirSync",
  "rmdirSync",
]);

/** Calls where the mutation target is the SECOND argument (the first is a
 *  source path that is only read or referenced). */
const DESTINATION_ARG = new Map<string, number>([
  ["renameSync", 1],
  ["rename", 1],
  ["copyFileSync", 1],
  ["copyFile", 1],
  ["symlinkSync", 1],
  ["symlink", 1],
  ["linkSync", 1],
  ["link", 1],
]);

/** Calls that are temp roots: `mkdtemp` isolates, `tmpdir` is shared. */
const TEMP_CALLS = new Set(["mkdtempSync", "mkdtemp", "tmpdir"]);

/** Calls that combine path pieces; classification is the union of their args. */
const PATH_CALLS = new Set(["resolve", "join", "normalize", "dirname"]);

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly call: string;
  readonly target: string;
}

interface Classification {
  /** Rooted in the checkout (cwd / test-file dir). */
  cwd: boolean;
  /** Goes through `mkdtemp` (a fresh isolated directory). */
  mkdtemp: boolean;
  /** Goes through the shared OS temp dir without `mkdtemp`. */
  sharedTemp: boolean;
  /** Contains a per-run dynamic value (template interpolation, helper call,
   *  unresolved identifier) rather than a fixed literal path. */
  dynamic: boolean;
  /** Carries the git-ignored `.foliplus` scratch segment. */
  scratch: boolean;
}

const EMPTY: Classification = {
  cwd: false,
  mkdtemp: false,
  sharedTemp: false,
  dynamic: false,
  scratch: false,
};

const allow = (part: Partial<Classification>): Classification => ({
  ...EMPTY,
  ...part,
});

const union = (parts: readonly Classification[]): Classification =>
  parts.reduce<Classification>(
    (acc, part) => ({
      cwd: acc.cwd || part.cwd,
      mkdtemp: acc.mkdtemp || part.mkdtemp,
      sharedTemp: acc.sharedTemp || part.sharedTemp,
      dynamic: acc.dynamic || part.dynamic,
      scratch: acc.scratch || part.scratch,
    }),
    EMPTY,
  );

const calleeName = (expr: ts.Expression): string | undefined => {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return undefined;
};

interface Definition {
  readonly name: string;
  readonly init: ts.Node;
  readonly pos: number;
}

/** Every local definition a write target may flow through: variable init,
 *  destructuring binding, function declaration, and later assignment. */
const collectDefinitions = (source: ts.SourceFile): Definition[] => {
  const definitions: Definition[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer;
      if (ts.isIdentifier(node.name)) {
        definitions.push({ name: node.name.text, init, pos: node.getStart() });
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        ts.isObjectLiteralExpression(init)
      ) {
        for (const element of node.name.elements) {
          if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) {
            continue;
          }
          const key =
            element.propertyName && ts.isIdentifier(element.propertyName)
              ? element.propertyName.text
              : element.name.text;
          const property = init.properties.find(
            prop =>
              ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) &&
              prop.name.text === key,
          );
          if (property && ts.isPropertyAssignment(property)) {
            definitions.push({
              name: element.name.text,
              init: property.initializer,
              pos: node.getStart(),
            });
          }
        }
      } else if (
        ts.isArrayBindingPattern(node.name) &&
        ts.isArrayLiteralExpression(init)
      ) {
        node.name.elements.forEach((element, index) => {
          const value = init.elements[index];
          if (ts.isBindingElement(element) && ts.isIdentifier(element.name) && value) {
            definitions.push({
              name: element.name.text,
              init: value,
              pos: node.getStart(),
            });
          }
        });
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      definitions.push({ name: node.name.text, init: node, pos: node.getStart() });
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      definitions.push({
        name: node.left.text,
        init: node.right,
        pos: node.getStart(),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return definitions;
};

/** The definition a name flows from at `use`, or `"param"` when a function
 *  parameter shadows it (opaque by design). Nearest definition before use wins;
 *  a local definition inside the parameter's own function overrides it. */
const resolveName = (
  name: string,
  use: ts.Node,
  definitions: readonly Definition[],
): ts.Node | "param" | undefined => {
  const usePos = use.getStart();
  for (let scope: ts.Node | undefined = use.parent; scope; scope = scope.parent) {
    if (
      ts.isFunctionLike(scope) &&
      scope.parameters.some(
        param => ts.isIdentifier(param.name) && param.name.text === name,
      )
    ) {
      const inside = definitions.filter(
        def => def.name === name && def.pos > scope.getStart() && def.pos < usePos,
      );
      return inside.length > 0 ? inside[inside.length - 1].init : "param";
    }
  }
  const before = definitions.filter(def => def.name === name && def.pos < usePos);
  return before.length > 0 ? before[before.length - 1].init : undefined;
};

const propertyKey = (property: ts.ObjectLiteralElementLike): string | undefined => {
  if (
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
    ts.isIdentifier(property.name)
  ) {
    return property.name.text;
  }
  return undefined;
};

/** Classification of a member read `base.name`. An unresolvable base is a
 *  runtime-only value: mark it dynamic instead of guessing. */
const classifyMember = (
  base: ts.Expression,
  name: string | undefined,
  definitions: readonly Definition[],
  depth: number,
): Classification => {
  if (ts.isIdentifier(base)) {
    const resolved = resolveName(base.text, base, definitions);
    if (resolved === undefined || resolved === "param") {
      return allow({ dynamic: true });
    }
    if (ts.isObjectLiteralExpression(resolved)) {
      const property = resolved.properties.find(prop => propertyKey(prop) === name);
      if (!property) return allow({ dynamic: true });
      if (ts.isPropertyAssignment(property)) {
        return classify(property.initializer, definitions, depth + 1);
      }
      return ts.isShorthandPropertyAssignment(property)
        ? classify(property.name, definitions, depth + 1)
        : allow({ dynamic: true });
    }
    return classify(resolved as ts.Expression, definitions, depth + 1);
  }
  const baseClass = classify(base, definitions, depth + 1);
  return baseClass.cwd || baseClass.mkdtemp || baseClass.sharedTemp || baseClass.scratch
    ? baseClass
    : allow({ dynamic: true });
};

const returnExpressions = (fn: ts.Node): ts.Expression[] => {
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && node !== fn) return;
    if (ts.isReturnStatement(node) && node.expression) {
      found.push(node.expression);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn, visit);
  return found;
};

const classifyReturns = (
  fn: ts.Node,
  definitions: readonly Definition[],
  depth: number,
): Classification => {
  if (depth > 10) return EMPTY;
  if (ts.isArrowFunction(fn)) {
    return ts.isBlock(fn.body)
      ? union(returnExpressions(fn).map(expr => classify(expr, definitions, depth + 1)))
      : classify(fn.body, definitions, depth + 1);
  }
  if (ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) {
    return union(
      returnExpressions(fn).map(expr => classify(expr, definitions, depth + 1)),
    );
  }
  return EMPTY;
};

const classifyPathCall = (
  name: string,
  args: readonly ts.Expression[],
  definitions: readonly Definition[],
  depth: number,
): Classification => {
  if (name === "tmpdir") return allow({ sharedTemp: true });
  if (name === "mkdtempSync" || name === "mkdtemp") {
    return allow({ mkdtemp: true });
  }
  if (name === "fileURLToPath") return allow({ cwd: true });
  if (PATH_CALLS.has(name)) {
    return union(args.map(arg => classify(arg, definitions, depth + 1)));
  }
  return EMPTY;
};

const classify = (
  expr: ts.Expression,
  definitions: readonly Definition[],
  depth = 0,
): Classification => {
  if (depth > 10) return EMPTY;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return allow({
      cwd: expr.text === ".",
      scratch: expr.text.split(/[\\/]/).includes(".foliplus"),
    });
  }
  if (ts.isNumericLiteral(expr)) return EMPTY;
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isSpreadElement(expr)
  ) {
    return classify(expr.expression, definitions, depth + 1);
  }
  if (ts.isPostfixUnaryExpression(expr) || ts.isPrefixUnaryExpression(expr)) {
    return allow({ dynamic: true });
  }
  if (ts.isConditionalExpression(expr)) {
    return union([
      classify(expr.whenTrue, definitions, depth + 1),
      classify(expr.whenFalse, definitions, depth + 1),
    ]);
  }
  if (ts.isBinaryExpression(expr)) {
    return union([
      classify(expr.left, definitions, depth + 1),
      classify(expr.right, definitions, depth + 1),
    ]);
  }
  if (ts.isTemplateExpression(expr)) {
    const inner = union(
      expr.templateSpans.map(span => classify(span.expression, definitions, depth + 1)),
    );
    return {
      ...inner,
      // A template interpolates at least one runtime value; keep the explicit
      // flag rather than letting the spread's default override it.
      dynamic: inner.dynamic || expr.templateSpans.length > 0,
    };
  }
  if (ts.isArrayLiteralExpression(expr)) {
    return union(
      expr.elements.map(element => classify(element, definitions, depth + 1)),
    );
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return union(
      expr.properties.map(property =>
        ts.isPropertyAssignment(property)
          ? classify(property.initializer, definitions, depth + 1)
          : ts.isShorthandPropertyAssignment(property)
            ? classify(property.name, definitions, depth + 1)
            : EMPTY,
      ),
    );
  }
  if (ts.isPropertyAccessExpression(expr)) {
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "process" &&
      expr.name.text === "cwd"
    ) {
      return allow({ cwd: true });
    }
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "process" &&
      expr.name.text === "pid"
    ) {
      return allow({ dynamic: true });
    }
    if (expr.expression.kind === ts.SyntaxKind.MetaProperty) {
      // import.meta.url / import.meta.dirname / import.meta.filename — all
      // resolve inside the checkout.
      return allow({ cwd: true });
    }
    return classifyMember(expr.expression, expr.name.text, definitions, depth + 1);
  }
  if (ts.isElementAccessExpression(expr)) {
    const argument = expr.argumentExpression;
    const base = ts.isIdentifier(expr.expression)
      ? resolveName(expr.expression.text, expr.expression, definitions)
      : undefined;
    if (base && base !== "param") {
      if (ts.isStringLiteral(argument) || ts.isNumericLiteral(argument)) {
        const index = ts.isNumericLiteral(argument)
          ? Number(argument.text)
          : argument.text;
        if (ts.isArrayLiteralExpression(base) && typeof index === "number") {
          const element = base.elements[index];
          return element ? classify(element, definitions, depth + 1) : EMPTY;
        }
        if (ts.isObjectLiteralExpression(base)) {
          const property = base.properties.find(prop => propertyKey(prop) === index);
          if (property && ts.isPropertyAssignment(property)) {
            return classify(property.initializer, definitions, depth + 1);
          }
        }
      }
      return classify(base as ts.Expression, definitions, depth + 1);
    }
    return allow({ dynamic: true });
  }
  if (ts.isIdentifier(expr)) {
    if (expr.text === "__dirname") return allow({ cwd: true });
    const resolved = resolveName(expr.text, expr, definitions);
    if (resolved === undefined || resolved === "param") {
      return allow({ dynamic: true });
    }
    return classify(resolved as ts.Expression, definitions, depth + 1);
  }
  if (ts.isNewExpression(expr)) {
    return ts.isIdentifier(expr.expression) && expr.expression.text === "URL"
      ? union(
          (expr.arguments ?? []).map(argument =>
            classify(argument, definitions, depth + 1),
          ),
        )
      : allow({ dynamic: true });
  }
  if (ts.isCallExpression(expr)) {
    const name = calleeName(expr.expression);
    if (
      name === "cwd" &&
      ts.isPropertyAccessExpression(expr.expression) &&
      ts.isIdentifier(expr.expression.expression) &&
      expr.expression.expression.text === "process"
    ) {
      return allow({ cwd: true });
    }
    if (name && TEMP_CALLS.has(name)) {
      return classifyPathCall(name, expr.arguments, definitions, depth);
    }
    if (name && PATH_CALLS.has(name)) {
      return classifyPathCall(name, expr.arguments, definitions, depth);
    }
    if (name === "fileURLToPath") return allow({ cwd: true });
    // A local helper call: follow its return values. When the callee resolves
    // to an alias of a path builtin, treat the call as that builtin.
    if (ts.isIdentifier(expr.expression)) {
      const resolved = resolveName(expr.expression.text, expr, definitions);
      if (resolved && resolved !== "param") {
        if (ts.isIdentifier(resolved)) {
          return classifyPathCall(resolved.text, expr.arguments, definitions, depth);
        }
        return classifyReturns(resolved, definitions, depth + 1);
      }
    }
    // Any other call (Date.now(), Math.random(), a dynamic helper) is a
    // runtime value: dynamic.
    return allow({ dynamic: true });
  }
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    return classifyReturns(expr, definitions, depth + 1);
  }
  return EMPTY;
};

const violates = (cls: Classification): boolean => {
  if (!cls.cwd && !cls.sharedTemp) return false;
  if (cls.mkdtemp || cls.scratch) return false;
  // A shared tmpdir root is only isolated when the relative path is per-run
  // dynamic; a fixed name in the shared temp dir is a collision.
  if (cls.sharedTemp && !cls.cwd && cls.dynamic) return false;
  return true;
};

const violationsIn = (file: string, text: string): Finding[] => {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const definitions = collectDefinitions(source);
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      const target = node.arguments[DESTINATION_ARG.get(name ?? "") ?? 0];
      if (name && WRITE_CALLS.has(name) && target) {
        if (violates(classify(target, definitions))) {
          findings.push({
            file: relative(REPO, file).replaceAll("\\", "/"),
            line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            call: name,
            target: target.getText(source),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
};

const walkTs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkTs(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

/** A cheap textual pre-filter: only files that mention a write call need the
 *  AST. Parsing every test file twice pushed this guard past the suite's 10 s
 *  ceiling on a loaded runner. */
const WRITE_HINT =
  /\b(?:writeFileSync|appendFileSync|writeFile|appendFile|unlinkSync|unlink|rmSync|rm|renameSync|rename|copyFileSync|copyFile|symlinkSync|symlink|linkSync|link|mkdirSync|rmdirSync)\s*\(/;

interface Scan {
  readonly findings: Finding[];
  /** Write calls seen by the AST pass (anti-vacuous evidence). */
  readonly calls: number;
  /** Files that survived the textual pre-filter. */
  readonly candidates: number;
}

let cached: Scan | undefined;

/** Parse the candidate files once and share the result between the two tests. */
const scanTree = (): Scan => {
  if (cached) return cached;
  const findings: Finding[] = [];
  let calls = 0;
  let candidates = 0;
  for (const file of walkTs(TEST_ROOT)) {
    const text = readFileSync(file, "utf8");
    if (!WRITE_HINT.test(text)) continue;
    candidates += 1;
    findings.push(...violationsIn(file, text));
    calls += countWriteCalls(text);
  }
  cached = { findings, calls, candidates };
  return cached;
};

const countWriteCalls = (text: string): number => {
  const source = ts.createSourceFile(
    "count.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (name && WRITE_CALLS.has(name)) count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
};

const synthetic = (text: string): Finding[] =>
  violationsIn(join(TEST_ROOT, "__synthetic.test.ts"), text);

const SYNTHETIC_HEADER = [
  'import { copyFileSync, linkSync, mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from "node:fs";',
  'import { tmpdir } from "node:os";',
  'import { join, resolve } from "node:path";',
].join("\n");

/** Every equivalent spelling of a checkout-rooted target. Adding a new one to
 *  the source must land here too — the guard passes only what it can resolve. */
const CHECKOUT_WRITE_FORMS: ReadonlyArray<readonly [string, string]> = [
  ["direct", 'writeFileSync(resolve(process.cwd(), "foliplus/js/x.ts"), "");'],
  [
    "const alias",
    'const targetA = resolve(process.cwd(), "foliplus/js/x.ts"); writeFileSync(targetA, "");',
  ],
  [
    "file-local root",
    'const ROOT_A = resolve("."); writeFileSync(resolve(ROOT_A, "foliplus/js/x.ts"), "");',
  ],
  [
    "array element",
    'const arrB = [resolve(process.cwd(), "foliplus/js/x.ts")]; writeFileSync(arrB[0], "");',
  ],
  [
    "member expression",
    'const specC = { target: resolve(process.cwd(), "foliplus/js/x.ts") }; writeFileSync(specC.target, "");',
  ],
  [
    "helper return",
    'const buildTarget = () => resolve(process.cwd(), "foliplus/js/x.ts"); writeFileSync(buildTarget(), "");',
  ],
  [
    "cwd alias function",
    'const cwdOfE = () => process.cwd(); writeFileSync(resolve(cwdOfE(), "foliplus/js/x.ts"), "");',
  ],
  [
    "later reassignment",
    'let reF; reF = resolve(process.cwd(), "foliplus/js/x.ts"); writeFileSync(reF, "");',
  ],
  [
    "destructuring binding",
    'const { leak: destG } = { leak: resolve(process.cwd(), "foliplus/js/x.ts") }; writeFileSync(destG, "");',
  ],
  [
    "import.meta.dirname",
    'writeFileSync(resolve(import.meta.dirname, "foliplus/js/x.ts"), "");',
  ],
  ["shared tmpdir root", 'writeFileSync(resolve(tmpdir(), "foliplus/js/x.ts"), "");'],
  [
    "rename destination",
    'renameSync("a.ts", resolve(process.cwd(), "foliplus/js/x.ts"));',
  ],
  [
    "copy destination",
    'copyFileSync("a.ts", resolve(process.cwd(), "foliplus/js/x.ts"));',
  ],
  [
    "symlink destination",
    'symlinkSync("a.ts", resolve(process.cwd(), "foliplus/js/x.ts"));',
  ],
  [
    "hard link destination",
    'linkSync("a.ts", resolve(process.cwd(), "foliplus/js/x.ts"));',
  ],
];

/** The empty, exact allowlist: every entry would need a mkdtemp reason. */
const ALLOW: readonly string[] = [];

describe("tests write only under temp roots", () => {
  it("keeps every write target out of the checkout", () => {
    const { findings } = scanTree();
    expect(findings.map(f => `${f.file}:${f.line} ${f.call}(${f.target})`)).toEqual([]);
    expect(ALLOW).toEqual([]);
  });

  it("flags every checkout-rooted write spelling (self-test matrix)", () => {
    for (const [label, source] of CHECKOUT_WRITE_FORMS) {
      const findings = synthetic(`${SYNTHETIC_HEADER}\n${source}`);
      expect(
        findings.map(f => f.call),
        `form not flagged: ${label}`,
      ).not.toEqual([]);
    }
  });

  it("flags a write through a scoped alias of process.cwd (self-test)", () => {
    const findings = synthetic(
      [
        'import { mkdirSync } from "node:fs";',
        "function seed() {",
        "  const cwd = process.cwd();",
        '  mkdirSync(cwd + "/foliplus/js/probe");',
        "}",
      ].join("\n"),
    );
    expect(findings).toHaveLength(1);
  });

  it("allows mkdtemp-isolated and .foliplus scratch roots (self-test)", () => {
    const findings = synthetic(
      [
        'import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join, resolve } from "node:path";',
        'const dir = mkdtempSync(join(tmpdir(), "fixture-"));',
        'writeFileSync(join(dir, "foliplus/js/a.ts"), "");',
        'const scratch = resolve(process.cwd(), ".foliplus", "tmp");',
        "mkdirSync(scratch, { recursive: true });",
      ].join("\n"),
    );
    expect(findings).toEqual([]);
  });

  it("allows a shared tmpdir only with a per-run dynamic segment (self-test)", () => {
    const findings = synthetic(
      [
        'import { writeFileSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        'writeFileSync(join(tmpdir(), `fixture-${Date.now()}-${Math.random()}.ts`), "");',
      ].join("\n"),
    );
    expect(findings).toEqual([]);
    const fixed = synthetic(
      [
        'import { writeFileSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        'import { join } from "node:path";',
        'writeFileSync(join(tmpdir(), "fixture.ts"), "");',
      ].join("\n"),
    );
    expect(fixed).toHaveLength(1);
  });

  it("does not flag a helper parameter (documented exemption)", () => {
    const findings = synthetic(
      [
        'import { writeFileSync } from "node:fs";',
        'const write = (target: string) => writeFileSync(target, "");',
        'write("p");',
      ].join("\n"),
    );
    expect(findings).toEqual([]);
  });

  it("scans a non-trivial share of the tree (anti-vacuous)", () => {
    const { calls, candidates } = scanTree();
    expect(candidates).toBeGreaterThan(20);
    expect(calls).toBeGreaterThan(50);
    expect(statSync(TEST_ROOT).isDirectory()).toBe(true);
  });
});
