// test/js/guard/throw-prefix - every thrown Error in production carries its module's [name] prefix.
//
// A throw is a message a caller may surface, so it must be attributable. The
// prefix comes from the module's one logger (`log.msg(...)`) or is already part
// of the message (a rethrow of a prefixed error). Pure model/resolve
// invariants have no logger by design and are listed with a reason; the list is
// exact and stale-checked so a moved or fixed throw cannot hide behind an old
// entry.
import { sourceFile } from "./kit/ast.js";
import { walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");
const ERROR_CONSTRUCTORS = new Set(["Error", "TypeError", "RangeError"]);

/** One Error throw: where it is, its message source, and whether that source
 *  already attributes the message to a module. */
type ThrowSite = {
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly isPrefixed: boolean;
};

/** Every class declared in one source, keyed by its name, with the expression
 *  its `extends` clause names (undefined for a class with no heritage). */
const classesOf = (sf: ts.SourceFile): Map<string, ts.Expression | undefined> => {
  const out = new Map<string, ts.Expression | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const ext = node.heritageClauses?.find(
        h => h.token === ts.SyntaxKind.ExtendsKeyword,
      );
      out.set(node.name.text, ext?.types[0]?.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** Whether a class name (transitively) extends a built-in error constructor.
 *  A project-owned error subclass is still an Error: `throw new MyError(...)`
 *  must carry the module prefix just like `throw new Error(...)`. */
const extendsError = (
  name: string,
  classes: ReadonlyMap<string, ts.Expression | undefined>,
  seen = new Set<string>(),
): boolean => {
  if (seen.has(name)) return false;
  seen.add(name);
  const ext = classes.get(name);
  if (ext === undefined) return false;
  const extName = ts.isIdentifier(ext) ? ext.text : null;
  if (extName === null) return false;
  if (ERROR_CONSTRUCTORS.has(extName)) return true;
  return extendsError(extName, classes, seen);
};

/** Whether a custom Error subclass's constructor hands a prefixed message to
 *  `super(...)` (`constructor(m: string) { super(log.msg(m)); }`). A bare
 *  message passed straight through (`class X extends Error {}` thrown as
 *  `new X("bare")`) is judged by the throw site, not here. */
const customSuperPrefixed = (
  sf: ts.SourceFile,
  name: string,
  classes: ReadonlyMap<string, ts.Expression | undefined>,
): boolean => {
  if (!extendsError(name, classes)) return false;
  let result = false;
  let isDone = false;
  const visit = (node: ts.Node): void => {
    if (isDone) return;
    if (ts.isClassDeclaration(node) && node.name?.text === name) {
      for (const member of node.members) {
        if (ts.isConstructorDeclaration(member) && member.body) {
          const scanSuper = (n: ts.Node): void => {
            if (isDone) return;
            if (
              ts.isCallExpression(n) &&
              (n.expression.kind === ts.SyntaxKind.SuperKeyword ||
                (ts.isIdentifier(n.expression) && n.expression.text === "super"))
            ) {
              result = isPrefixed(n.arguments?.[0] ?? null);
              isDone = true;
              return;
            }
            ts.forEachChild(n, scanSuper);
          };
          ts.forEachChild(member.body, scanSuper);
          return;
        }
      }
      // No explicit constructor: the default passes the throw-site arguments
      // to super, so the throw site judges the message.
      isDone = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return result;
};

/** The constructor name of `throw new <Error subclass>(...)`, or null for any
 *  other thrown expression (a rethrow of an object, a string, ...). */
const errorConstructor = (
  node: ts.ThrowStatement,
  classes: ReadonlyMap<string, ts.Expression | undefined>,
): string | null => {
  const thrown = node.expression;
  if (!ts.isNewExpression(thrown) || !ts.isIdentifier(thrown.expression)) return null;
  const name = thrown.expression.text;
  if (ERROR_CONSTRUCTORS.has(name)) return name;
  return extendsError(name, classes) ? name : null;
};

/** Whether the message already carries an attribution: a `*.msg(...)` call
 *  (the logger's prefix constructor) or a literal that starts with `[name]`.
 *  Everything else is bare and needs an allowlist reason. */
const isPrefixed = (message: ts.Expression | null): boolean => {
  if (message === null) return false;
  if (
    ts.isCallExpression(message) &&
    ts.isPropertyAccessExpression(message.expression) &&
    message.expression.name.text === "msg"
  ) {
    return true;
  }
  return ts.isStringLiteralLike(message) && message.text.startsWith("[");
};

/** Every Error throw in one source, with its 1-based line. */
const throwSites = (file: string, source: string): ThrowSite[] => {
  const sf = sourceFile(file, source);
  const classes = classesOf(sf);
  const out: ThrowSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isThrowStatement(node)) {
      const ctor = errorConstructor(node, classes);
      if (ctor !== null) {
        const message = (node.expression as ts.NewExpression).arguments?.[0] ?? null;
        // A project-owned error subclass may build its message inside the
        // constructor (`super(log.msg(...))`), so the throw-site first argument
        // alone would mis-read a prefixed message as bare.
        const isPrefixedMessage =
          isPrefixed(message) ||
          (!ERROR_CONSTRUCTORS.has(ctor) && customSuperPrefixed(sf, ctor, classes));
        out.push({
          file,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          message: message?.getText(sf) ?? "<no message>",
          isPrefixed: isPrefixedMessage,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** A deliberate exception: an exact line whose bare throw is an invariant of a
 *  pure module with no logger. */
type Allowance = {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
};

const keyOf = (site: { file: string; line: number }): string =>
  `${site.file}:${site.line}`;

/** Pure model/resolve invariants: no logger exists in these layers, and the
 *  message is internal evidence, not something a component surfaces. */
const ALLOWLIST: readonly Allowance[] = [
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 44,
    reason:
      "midpoint precondition a < b in the pure order-key model; the model layer owns no logger",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 48,
    reason:
      "unreachable trailing-zero rank (validateOrderKey rejects it first); pure key model",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 73,
    reason:
      "invalid order key: the integer part is shorter than its first digit declares; pure key parse",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 81,
    reason:
      "invalid integer part: a defensive length check, unreachable for validated keys",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 90,
    reason: "the smallest integer is not a valid order key; pure key validation",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 93,
    reason: "a trailing-zero fraction is not a valid order key; pure key validation",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 165,
    reason: "defensive decrement overflow; the smallest integer is rejected upstream",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    line: 184,
    reason:
      "unreachable increment overflow at the largest head (v8-ignored); pure key model",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 86,
    reason:
      "exhaustive FILTER_OP switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 92,
    reason:
      "exhaustive FilterExpr switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 171,
    reason:
      "exhaustive FILTER_OP switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 177,
    reason:
      "exhaustive FilterExpr switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/runtime/revisionStore.ts",
    line: 31,
    reason:
      "an unknown scope is a programming error in the pure revision store; the module has no logger",
  },
];

/** Every bare or stale throw-prefix violation. Pure, so the injected cases
 *  below exercise the same predicate as the production assertion. */
const prefixProblems = (
  sites: readonly ThrowSite[],
  allowlist: readonly Allowance[] = ALLOWLIST,
): string[] => {
  const problems: string[] = [];
  const allowed = new Map(allowlist.map(entry => [keyOf(entry), entry]));
  for (const entry of allowlist) {
    if (entry.reason.trim().length === 0) {
      problems.push(`${keyOf(entry)}: allowlist entry needs a reason`);
    }
  }
  for (const site of sites) {
    if (site.isPrefixed) continue;
    if (!allowed.has(keyOf(site))) {
      problems.push(
        `${keyOf(site)}: bare throw needs log.msg(...) or an allowlist reason: ${site.message}`,
      );
    }
  }
  for (const entry of allowlist) {
    if (!sites.some(site => keyOf(site) === keyOf(entry) && !site.isPrefixed)) {
      problems.push(
        `${keyOf(entry)}: stale allowlist entry - no bare throw at this line`,
      );
    }
  }
  return problems;
};

/** Every Error throw in the production tree, keyed repo-relative. */
const productionSites = (): ThrowSite[] =>
  walkProductionTs(JS_ROOT).flatMap(absolute => {
    const file = relative(ROOT, absolute).replace(/\\/g, "/");
    return throwSites(file, readFileSync(absolute, "utf8"));
  });

describe("throw prefix", () => {
  it("scans a non-trivial production tree", () => {
    expect(walkProductionTs(JS_ROOT).length).toBeGreaterThan(400);
    expect(productionSites().length).toBeGreaterThan(50);
  }, 120_000);

  it("prefixes every production throw outside the pure-invariant allowlist", () => {
    expect(prefixProblems(productionSites())).toEqual([]);
  }, 120_000);

  it("keeps the allowlist exact and non-empty", () => {
    expect(ALLOWLIST.length).toBe(13);
  });

  it("visits project Error subclass throws, not only the three built-ins", () => {
    // The blind spot this guard closed: a project-owned Error subclass throw
    // (`new MyError(...)` where MyError extends Error) was never visited, so a
    // bare subclass message could hide behind the built-in set. Pin that the
    // production scan really reads them and finds them prefixed, so the path
    // cannot silently stop matching.
    const sites = productionSites();
    const palette = sites.find(
      s =>
        s.file === "foliplus/js/core/value/palette.ts" &&
        s.message.includes("chroma cannot build"),
    );
    expect(
      palette,
      "the PaletteConfigError subclass throw must be scanned",
    ).toBeDefined();
    expect(palette?.isPrefixed).toBe(true);
    const filterHost = sites.find(
      s => s.file === "foliplus/js/core/layer/runtime/filterStore.ts",
    );
    expect(
      filterHost,
      "the FilterHostFailure subclass throw must be scanned",
    ).toBeDefined();
    expect(filterHost?.isPrefixed).toBe(true);
  });

  it("turns RED on a bare throw", () => {
    const problems = prefixProblems(
      throwSites("probe.ts", 'throw new Error("bare");'),
      [],
    );
    expect(problems).toContainEqual(
      expect.stringContaining("bare throw needs log.msg"),
    );
  });

  it("accepts log.msg and an already-prefixed literal", () => {
    expect(
      prefixProblems(throwSites("probe.ts", 'throw new Error(log.msg("x"));'), []),
    ).toEqual([]);
    expect(
      prefixProblems(throwSites("probe.ts", 'throw new Error("[Probe] x");'), []),
    ).toEqual([]);
  });

  it("turns RED on a bare project-owned Error subclass throw", () => {
    // A project error subclass is still an Error: `throw new MyError("bare")`
    // must carry the module prefix. A constructor-only view of the throw site
    // (the three built-ins) never visits it, so the blind spot is a bare
    // subclass message hiding behind `new MyError(...)`.
    const source = [
      "class MyError extends Error {}",
      "const f = () => { throw new MyError('bare'); };",
    ].join("\n");
    expect(prefixProblems(throwSites("probe.ts", source), [])).toContainEqual(
      expect.stringContaining("bare throw needs log.msg"),
    );
  });

  it("covers a transitive Error subclass", () => {
    const source = [
      "class BaseError extends Error {}",
      "class HostError extends BaseError {}",
      "const f = () => { throw new HostError('bare'); };",
    ].join("\n");
    expect(prefixProblems(throwSites("probe.ts", source), [])).toContainEqual(
      expect.stringContaining("bare throw needs log.msg"),
    );
  });

  it("accepts a project Error subclass whose constructor prefixes its message", () => {
    // `super(log.msg(...))` inside the constructor is the prefixed form even
    // though the throw-site first argument is not the message.
    const source = [
      "class HostError extends Error {",
      "  constructor(message: string) { super(log.msg(message)); }",
      "}",
      "const f = () => { throw new HostError('x'); };",
    ].join("\n");
    expect(prefixProblems(throwSites("probe.ts", source), [])).toEqual([]);
  });

  it("accepts a project Error subclass thrown with a prefixed literal", () => {
    const source = [
      "class HostError extends Error {}",
      "const f = () => { throw new HostError('[Probe] x'); };",
    ].join("\n");
    expect(prefixProblems(throwSites("probe.ts", source), [])).toEqual([]);
  });

  it("turns RED on a stale allowlist entry", () => {
    const problems = prefixProblems(
      throwSites("probe.ts", 'throw new Error(log.msg("x"));'),
      [{ file: "probe.ts", line: 1, reason: "pure invariant" }],
    );
    expect(problems).toContainEqual(expect.stringContaining("stale allowlist entry"));
  });
});
