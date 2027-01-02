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
  /** The enclosing function name; "<module>" for a top-level throw. */
  readonly symbol: string;
  readonly message: string;
  readonly prefixed: boolean;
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
  let done = false;
  const visit = (node: ts.Node): void => {
    if (done) return;
    if (ts.isClassDeclaration(node) && node.name?.text === name) {
      for (const member of node.members) {
        if (ts.isConstructorDeclaration(member) && member.body) {
          const scanSuper = (n: ts.Node): void => {
            if (done) return;
            if (
              ts.isCallExpression(n) &&
              (n.expression.kind === ts.SyntaxKind.SuperKeyword ||
                (ts.isIdentifier(n.expression) && n.expression.text === "super"))
            ) {
              result = isPrefixed(n.arguments?.[0] ?? null);
              done = true;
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
      done = true;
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

/** The name of the function a node belongs to, or null for module scope.
 *  Allowlist entries name a throw by this symbol plus its message text, so
 *  moving code inside the function never drifts the allowlist. */
const functionNameOf = (node: ts.Node): string | null => {
  if (
    (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
    node.name !== undefined &&
    ts.isIdentifier(node.name)
  ) {
    return node.name.text;
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  ) {
    return node.parent.name.text;
  }
  return null;
};

/** Every Error throw in one source, with its 1-based line and enclosing symbol. */
const throwSites = (file: string, source: string): ThrowSite[] => {
  const sf = sourceFile(file, source);
  const classes = classesOf(sf);
  const out: ThrowSite[] = [];
  const visit = (node: ts.Node, symbol: string): void => {
    const current = functionNameOf(node) ?? symbol;
    if (ts.isThrowStatement(node)) {
      const ctor = errorConstructor(node, classes);
      if (ctor !== null) {
        const message = (node.expression as ts.NewExpression).arguments?.[0] ?? null;
        // A project-owned error subclass may build its message inside the
        // constructor (`super(log.msg(...))`), so the throw-site first argument
        // alone would mis-read a prefixed message as bare.
        const prefixed =
          isPrefixed(message) ||
          (!ERROR_CONSTRUCTORS.has(ctor) && customSuperPrefixed(sf, ctor, classes));
        out.push({
          file,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          symbol: current,
          message: message?.getText(sf) ?? "<no message>",
          prefixed,
        });
      }
    }
    ts.forEachChild(node, child => visit(child, current));
  };
  visit(sf, "<module>");
  return out;
};

/** A deliberate exception: a bare throw located by file + enclosing symbol +
 *  message text, plus the 1-based occurrence when the same symbol throws the
 *  same message more than once. No absolute line number: a pure module's
 *  invariant throw is identified by what it is, not where it sits. */
type Allowance = {
  readonly file: string;
  readonly symbol: string;
  readonly message: string;
  /** Required when more than one bare throw shares file+symbol+message. */
  readonly occurrence?: number;
  readonly reason: string;
};

const locatorOf = (
  entry: Pick<Allowance, "file" | "symbol" | "message" | "occurrence">,
): string =>
  `${entry.file}#${entry.symbol}: ${entry.message}${
    entry.occurrence === undefined ? "" : ` (occurrence ${entry.occurrence})`
  }`;

/** Pure model/resolve invariants: no logger exists in these layers, and the
 *  message is internal evidence, not something a component surfaces. */
const ALLOWLIST: readonly Allowance[] = [
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "midpoint",
    message: "`${a} >= ${b}`",
    reason:
      "midpoint precondition a < b in the pure order-key model; the model layer owns no logger",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "midpoint",
    message: '"trailing zero"',
    reason:
      "unreachable trailing-zero rank (validateOrderKey rejects it first); pure key model",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "getIntegerPart",
    message: "`invalid order key: ${key}`",
    reason:
      "invalid order key: the integer part is shorter than its first digit declares; pure key parse",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "validateInteger",
    message: "`invalid integer part of order key: ${x}`",
    reason:
      "invalid integer part: a defensive length check, unreachable for validated keys",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "validateOrderKey",
    message: "`invalid order key: ${key}`",
    occurrence: 1,
    reason: "the smallest integer is not a valid order key; pure key validation",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "validateOrderKey",
    message: "`invalid order key: ${key}`",
    occurrence: 2,
    reason: "a trailing-zero fraction is not a valid order key; pure key validation",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "generateKeyBetween",
    message: '"cannot decrement any more"',
    reason: "defensive decrement overflow; the smallest integer is rejected upstream",
  },
  {
    file: "foliplus/js/core/layer/model/order.ts",
    symbol: "generateKeyBetween",
    message: '"cannot increment any more"',
    reason:
      "unreachable increment overflow at the largest head (v8-ignored); pure key model",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    symbol: "matchesValues",
    message: "`unknown filter op: ${exhaustive}`",
    reason:
      "exhaustive FILTER_OP switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    symbol: "matchesValues",
    message: "`unknown filter kind: ${exhaustive}`",
    reason:
      "exhaustive FilterExpr switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    symbol: "compileExpr",
    message: "`unknown filter op: ${exhaustive}`",
    reason:
      "exhaustive FILTER_OP switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    symbol: "compileExpr",
    message: "`unknown filter kind: ${exhaustive}`",
    reason:
      "exhaustive FilterExpr switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/runtime/revisionStore.ts",
    symbol: "checkScope",
    message: '`revisionStore: unknown scope "${scope}"`',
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
  const allowed = new Set<ThrowSite>();
  for (const entry of allowlist) {
    if (entry.reason.trim().length === 0) {
      problems.push(`${locatorOf(entry)}: allowlist entry needs a reason`);
    }
    const matches = sites.filter(
      site =>
        site.file === entry.file &&
        site.symbol === entry.symbol &&
        site.message === entry.message,
    );
    if (matches.length === 0) {
      problems.push(
        `${locatorOf(entry)}: stale allowlist entry - no throw at this locator`,
      );
      continue;
    }
    if (entry.occurrence === undefined && matches.length > 1) {
      problems.push(
        `${locatorOf(entry)}: ambiguous allowlist entry - ${matches.length} throws match; add an occurrence`,
      );
      continue;
    }
    const target = matches[(entry.occurrence ?? 1) - 1];
    if (!target || target.prefixed) {
      problems.push(
        `${locatorOf(entry)}: stale allowlist entry - no bare throw at this locator`,
      );
      continue;
    }
    if (allowed.has(target)) {
      problems.push(
        `${locatorOf(entry)}: duplicate allowlist entry for the same throw`,
      );
      continue;
    }
    allowed.add(target);
  }
  for (const site of sites) {
    if (site.prefixed) continue;
    if (!allowed.has(site)) {
      problems.push(
        `${site.file}:${site.line}: bare throw needs log.msg(...) or an allowlist reason: ${site.message}`,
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
    expect(palette?.prefixed).toBe(true);
    const filterHost = sites.find(
      s => s.file === "foliplus/js/core/layer/runtime/filterStore.ts",
    );
    expect(
      filterHost,
      "the FilterHostFailure subclass throw must be scanned",
    ).toBeDefined();
    expect(filterHost?.prefixed).toBe(true);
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
      [
        {
          file: "probe.ts",
          symbol: "<module>",
          message: 'log.msg("x")',
          reason: "pure invariant",
        },
      ],
    );
    expect(problems).toContainEqual(expect.stringContaining("stale allowlist entry"));
  });

  it("locates an allowlisted throw by symbol and message, not by line", () => {
    // Moving the throw down inside the function must not drift the allowlist:
    // the entry names the enclosing function and the message text.
    const source = [
      "const probe = () => {",
      "  const padding = 1;",
      "  const more = padding + 1;",
      '  throw new Error("bare invariant");',
      "};",
    ].join("\n");
    const sites = throwSites("probe.ts", source);
    expect(sites).toHaveLength(1);
    expect(sites[0]!.symbol).toBe("probe");
    expect(
      prefixProblems(sites, [
        {
          file: "probe.ts",
          symbol: "probe",
          message: '"bare invariant"',
          reason: "pure invariant",
        },
      ]),
    ).toEqual([]);
  });

  it("rejects an ambiguous symbol+message locator and accepts an occurrence", () => {
    const source = [
      "const probe = () => {",
      '  if (a) throw new Error("dup");',
      '  if (b) throw new Error("dup");',
      "};",
    ].join("\n");
    const sites = throwSites("probe.ts", source);
    const entry = {
      file: "probe.ts",
      symbol: "probe",
      message: '"dup"',
      reason: "pure invariant",
    };
    expect(prefixProblems(sites, [entry])).toContainEqual(
      expect.stringContaining("ambiguous allowlist entry"),
    );
    expect(
      prefixProblems(sites, [
        { ...entry, occurrence: 1 },
        { ...entry, occurrence: 2 },
      ]),
    ).toEqual([]);
  });
});
