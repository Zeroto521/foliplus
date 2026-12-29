// test/js/guard/no-direct-console - console output exists only in platform/log.
//
// platform/log.ts is the console wrapper: every other production module reports
// through a Logger so the `[name]` prefix and the console target stay one
// decision. A direct console reference bypasses both and cannot be attributed.
// The rule is the invariant; the owner file is exempt by identity, not through
// an allowlist entry, and the exemption is asserted non-vacuous (the file must
// really touch console).
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
/** The one module allowed to touch the console: it IS the console wrapper. */
const CONSOLE_OWNER = "foliplus/js/platform/log.ts";

type ConsoleUse = { file: string; line: number; member: string };

/** Whether an identifier sits in a name position rather than a reference: a
 *  binding/parameter/member name. Those are not uses of a destructured console
 *  member, so the scan must skip them (`const { warn } = console` declares
 *  `warn`; it does not use it). */
const isNamePosition = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isClassDeclaration(parent) && parent.name === node) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isImportSpecifier(parent) && parent.name === node)
  );
};

/** How an identifier is bound in its nearest scope. `console` means it is an
 *  alias of the console object (`const c = console`); `member` means it is a
 *  destructured console member (`const { warn } = console`). */
type ConsoleBinding = "console" | "member" | "other";

/** Every `console` reference in one source: a direct member access
 *  (`console.warn`), an element access (`console["warn"]`), an alias member
 *  access (`const c = console; c.warn`), or a destructured member use
 *  (`const { warn } = console; warn()`). A member read counts even when it is
 *  not called: the bypass is the reference, not the call. The walk is
 *  scope-aware so a shadowing inner declaration of the same name is not read as
 *  a console use. */
const consoleUses = (file: string, source: string): ConsoleUse[] => {
  const sf = sourceFile(file, source);
  const out: ConsoleUse[] = [];
  const scopes: Map<string, ConsoleBinding>[] = [];
  let current = new Map<string, ConsoleBinding>();
  scopes.push(current);
  /** Nearest scope that declares a name, and how it is bound there. */
  const lookup = (name: string): ConsoleBinding | null => {
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const binding = scopes[index].get(name);
      if (binding !== undefined) return binding;
    }
    return null;
  };
  const bind = (name: ts.Identifier, kind: ConsoleBinding): void => {
    current.set(name.text, kind);
  };
  /** Whether an expression is the console object: the global identifier, or a
   *  module/function-local alias of it. */
  const isConsoleObject = (expr: ts.Expression): boolean =>
    (ts.isIdentifier(expr) && expr.text === "console") ||
    (ts.isIdentifier(expr) && lookup(expr.text) === "console");
  const record = (node: ts.Node, member: string): void => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    out.push({ file, line: line + 1, member });
  };
  const visit = (node: ts.Node): void => {
    const pushesScope =
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseBlock(node);
    if (pushesScope) {
      current = new Map();
      scopes.push(current);
    }
    if (ts.isVariableDeclaration(node)) {
      const init = node.initializer;
      if (init !== undefined && ts.isIdentifier(init) && init.text === "console") {
        if (ts.isIdentifier(node.name)) bind(node.name, "console");
        else if (ts.isObjectBindingPattern(node.name)) {
          for (const element of node.name.elements) {
            if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
              bind(element.name, "member");
            }
          }
        }
      } else if (ts.isIdentifier(node.name)) {
        bind(node.name, "other");
      }
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      bind(node.name, "other");
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isInterfaceDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      bind(node.name, "other");
    }
    if (ts.isPropertyAccessExpression(node) && isConsoleObject(node.expression)) {
      record(node, node.getText(sf));
    } else if (
      ts.isElementAccessExpression(node) &&
      isConsoleObject(node.expression) &&
      node.argumentExpression !== undefined &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      record(node, node.getText(sf));
    } else if (
      ts.isIdentifier(node) &&
      lookup(node.text) === "member" &&
      !isNamePosition(node)
    ) {
      record(node, node.text);
    }
    ts.forEachChild(node, visit);
    if (pushesScope) {
      scopes.pop();
      current = scopes[scopes.length - 1];
    }
  };
  visit(sf);
  return out;
};

/** Exact file exemptions with a reason. Empty: only the owner is exempt. */
const ALLOWLIST: Readonly<Record<string, string>> = {};

const unallowed = (
  uses: ConsoleUse[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): ConsoleUse[] =>
  uses.filter(use => use.file !== CONSOLE_OWNER && !(use.file in allow));

const staleAllowlist = (
  uses: ConsoleUse[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): string[] => Object.keys(allow).filter(file => !uses.some(use => use.file === file));

const productionUses = (): ConsoleUse[] =>
  [...productionSources(ROOT)].flatMap(([file, source]) => consoleUses(file, source));

describe("no direct console", () => {
  it("scans a non-trivial production tree", () => {
    expect(productionSources(ROOT).size).toBeGreaterThan(400);
  });

  it("keeps every production console reference in platform/log", () => {
    const uses = productionUses();
    // The owner exemption is real, not vacuous: log.ts is the console wrapper.
    expect(uses.some(use => use.file === CONSOLE_OWNER)).toBe(true);
    expect(unallowed(uses)).toEqual([]);
  });

  it("the allowlist is live: no stale entry, every reason non-empty", () => {
    const uses = productionUses();
    expect(staleAllowlist(uses)).toEqual([]);
    for (const [file, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.trim().length, `${file} needs a reason`).toBeGreaterThan(0);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  it("teeth: a console reference is a violation, a logger call is not", () => {
    const uses = consoleUses(
      "foliplus/js/core/probe.ts",
      ['console.warn("x");', 'logger.warn("y");', "const w = console.error;"].join(
        "\n",
      ),
    );
    expect(uses.map(use => use.member)).toEqual(["console.warn", "console.error"]);
    expect(unallowed(uses)).toHaveLength(2);
  });

  it("teeth: an element access, an alias and a destructured member are console uses", () => {
    const source = [
      'console["debug"]("x");',
      "const c = console;",
      "c.info(\"y\");",
      "const { warn } = console;",
      "warn(\"z\");",
    ].join("\n");
    expect(consoleUses("x.ts", source).map(use => use.member)).toEqual([
      'console["debug"]',
      "c.info",
      "warn",
    ]);
  });

  it("teeth: a shadowing local declaration is not read as a console use", () => {
    const source = [
      "const c = console;",
      "function f() {",
      "  const c = makeLogger();",
      "  c.info(\"x\");",
      "}",
      "c.error(\"y\");",
    ].join("\n");
    const members = consoleUses("x.ts", source).map(use => use.member);
    expect(members).toEqual(["c.error"]);
  });

  it("teeth: the owner file is filtered and a stale entry is reported", () => {
    const owner = consoleUses(CONSOLE_OWNER, 'console.debug("x");');
    expect(unallowed(owner)).toEqual([]);
    const allow = { "foliplus/js/core/probe.ts": "probe owns a console shim" };
    expect(staleAllowlist([], allow)).toEqual(["foliplus/js/core/probe.ts"]);
  });
});
