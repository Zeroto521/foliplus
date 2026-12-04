// test/js/guard/test-write-isolation — a test may write only under a temp root, never the checkout.
//
// Guard files that inject fixtures by writing into the live checkout race every
// other guard that walks `foliplus/js` in parallel: the injected file shows up
// as an extra source file (assertion drift) or disappears between readdir and
// statSync/readFileSync (ENOENT/EPERM). crs-conversion-boundary's probe was the
// one live-tree write in the suite and caused exactly that flake.
//
// This guard parses the TypeScript AST (not a regex) and resolves the first
// argument of every write/delete call through its lexical scope:
//   - a path rooted in `process.cwd()`, `resolve(".")`, `__dirname` or
//     `import.meta.url` is INSIDE the checkout;
//   - `mkdtempSync(...)`/`tmpdir()` anywhere in the chain makes it temp-isolated;
//   - a `.foliplus` segment is the git-ignored scratch root (allowed).
// A checkout-rooted chain without a temp/scratch escape is a violation.
//
// Scope limit (deliberate): a path that is a function parameter is opaque —
// the guard cannot prove where a helper's caller points. Writing through a
// helper param is therefore not flagged; the invariant is enforced on paths a
// test derives itself. The allowlist is empty and exact: the one grandfather
// (crs-conversion-boundary) is fixed, so a new live-tree write fails at review
// time instead of as a flake later.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const TEST_ROOT = join(REPO, "test", "js");

/** Calls whose first argument is a mutation target. */
const WRITE_CALLS = new Set([
  "writeFileSync",
  "appendFileSync",
  "writeFile",
  "unlinkSync",
  "unlink",
  "rmSync",
  "rm",
  "renameSync",
  "copyFileSync",
  "mkdirSync",
  "rmdirSync",
]);

/** Calls that make a path temp-isolated. */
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
  /** Goes through mkdtemp/tmpdir. */
  temp: boolean;
  /** Carries the git-ignored `.foliplus` scratch segment. */
  scratch: boolean;
}

const EMPTY: Classification = { cwd: false, temp: false, scratch: false };

const union = (parts: readonly Classification[]): Classification =>
  parts.reduce<Classification>(
    (acc, part) => ({
      cwd: acc.cwd || part.cwd,
      temp: acc.temp || part.temp,
      scratch: acc.scratch || part.scratch,
    }),
    EMPTY,
  );

const calleeName = (expr: ts.Expression): string | undefined => {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return undefined;
};

/** The initializer a name resolves to in the lexical scope of `use`, or
 *  `"param"` when a function parameter shadows it (opaque by design). */
const resolveName = (
  name: string,
  use: ts.Node,
): ts.Expression | "param" | undefined => {
  const usePos = use.getStart();
  let scope: ts.Node | undefined = use.parent;
  while (scope) {
    if (ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope)) {
      const statements: readonly ts.Statement[] = scope.statements;
      let found: ts.Expression | undefined;
      for (const statement of statements) {
        if (statement.getStart() > usePos) break;
        if (!ts.isVariableStatement(statement)) continue;
        for (const decl of statement.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name) &&
            decl.name.text === name &&
            decl.initializer &&
            decl.getStart() < usePos
          ) {
            found = decl.initializer;
          }
        }
      }
      if (found) return found;
    }
    if (
      ts.isFunctionLike(scope) &&
      scope.parameters.some(
        param => ts.isIdentifier(param.name) && param.name.text === name,
      )
    ) {
      return "param";
    }
    scope = scope.parent;
  }
  return undefined;
};

const classify = (expr: ts.Expression, depth = 0): Classification => {
  if (depth > 8) return EMPTY;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return {
      cwd: expr.text === ".",
      temp: false,
      scratch: expr.text.split(/[\\/]/).includes(".foliplus"),
    };
  }
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) {
    return classify(expr.expression, depth + 1);
  }
  if (ts.isNonNullExpression(expr)) return classify(expr.expression, depth + 1);
  if (ts.isConditionalExpression(expr)) {
    return union([
      classify(expr.whenTrue, depth + 1),
      classify(expr.whenFalse, depth + 1),
    ]);
  }
  if (ts.isBinaryExpression(expr)) {
    return union([classify(expr.left, depth + 1), classify(expr.right, depth + 1)]);
  }
  if (ts.isTemplateExpression(expr)) {
    return union(expr.templateSpans.map(span => classify(span.expression, depth + 1)));
  }
  if (ts.isPropertyAccessExpression(expr)) {
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "process" &&
      expr.name.text === "cwd"
    ) {
      return { ...EMPTY, cwd: true };
    }
    if (
      expr.expression.kind === ts.SyntaxKind.MetaProperty &&
      expr.name.text === "url"
    ) {
      return { ...EMPTY, cwd: true };
    }
    return EMPTY;
  }
  if (ts.isIdentifier(expr)) {
    if (expr.text === "__dirname") return { ...EMPTY, cwd: true };
    const resolved = resolveName(expr.text, expr);
    if (resolved === undefined || resolved === "param") return EMPTY;
    return classify(resolved, depth + 1);
  }
  if (ts.isNewExpression(expr)) {
    return ts.isIdentifier(expr.expression) && expr.expression.text === "URL"
      ? union((expr.arguments ?? []).map(arg => classify(arg, depth + 1)))
      : EMPTY;
  }
  if (ts.isCallExpression(expr)) {
    const name = calleeName(expr.expression);
    if (
      name === "cwd" &&
      ts.isPropertyAccessExpression(expr.expression) &&
      ts.isIdentifier(expr.expression.expression) &&
      expr.expression.expression.text === "process"
    ) {
      return { ...EMPTY, cwd: true };
    }
    if (name && TEMP_CALLS.has(name)) return { ...EMPTY, temp: true };
    if (name && PATH_CALLS.has(name)) {
      return union(expr.arguments.map(arg => classify(arg, depth + 1)));
    }
    if (name === "fileURLToPath") return { ...EMPTY, cwd: true };
    return EMPTY;
  }
  return EMPTY;
};

const violationsIn = (file: string, text: string): Finding[] => {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      const first = node.arguments[0];
      if (name && WRITE_CALLS.has(name) && first) {
        const cls = classify(first);
        if (cls.cwd && !cls.temp && !cls.scratch) {
          findings.push({
            file: relative(REPO, file).replaceAll("\\", "/"),
            line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            call: name,
            target: first.getText(source),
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
  /\b(?:writeFileSync|appendFileSync|writeFile|unlinkSync|unlink|rmSync|rm|renameSync|copyFileSync|mkdirSync|rmdirSync)\s*\(/;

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

/** The empty, exact allowlist: every entry would need a mkdtemp reason. */
const ALLOW: readonly string[] = [];

describe("tests write only under temp roots", () => {
  it("keeps every write target out of the checkout", () => {
    const { findings } = scanTree();
    expect(findings.map(f => `${f.file}:${f.line} ${f.call}(${f.target})`)).toEqual([]);
    expect(ALLOW).toEqual([]);
  });

  it("flags a cwd-rooted write (self-test)", () => {
    const findings = synthetic(
      [
        'import { writeFileSync, unlinkSync } from "node:fs";',
        'import { resolve } from "node:path";',
        'const ROOT = resolve(".");',
        'const probe = resolve(ROOT, "foliplus/js/core/geocode/__probe.ts");',
        'writeFileSync(probe, "");',
        "unlinkSync(probe);",
      ].join("\n"),
    );
    expect(findings.map(f => f.call)).toEqual(["writeFileSync", "unlinkSync"]);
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

  it("does not flag a helper parameter (scope limit, documented)", () => {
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
