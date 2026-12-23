// test/js/guard/throw-prefix - every thrown Error in production carries its module's [name] prefix.
//
// A throw is a message a caller may surface, so it must be attributable. The
// prefix comes from the module's one logger (`log.msg(...)`) or is already part
// of the message (a rethrow of a prefixed error). Pure model/resolve
// invariants have no logger by design and are listed with a reason; the list is
// exact and stale-checked so a moved or fixed throw cannot hide behind an old
// entry.
import { walkProductionTs } from "./shared/source-scan.js";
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
  readonly prefixed: boolean;
};

/** The constructor name of `throw new Error/TypeError/RangeError(...)`, or null
 *  for any other thrown expression (a rethrow of an object, a string, ...). */
const errorConstructor = (node: ts.ThrowStatement): string | null => {
  const thrown = node.expression;
  if (!ts.isNewExpression(thrown) || !ts.isIdentifier(thrown.expression)) return null;
  return ERROR_CONSTRUCTORS.has(thrown.expression.text) ? thrown.expression.text : null;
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
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const out: ThrowSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isThrowStatement(node) && errorConstructor(node) !== null) {
      const message = (node.expression as ts.NewExpression).arguments?.[0] ?? null;
      out.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        message: message?.getText(sf) ?? "<no message>",
        prefixed: isPrefixed(message),
      });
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
    line: 85,
    reason:
      "exhaustive FILTER_OP switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 91,
    reason:
      "exhaustive FilterExpr switch; the never assignment is the real compile-time gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 170,
    reason:
      "exhaustive FILTER_OP switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/resolve/filterEval.ts",
    line: 176,
    reason:
      "exhaustive FilterExpr switch in the second evaluator; the never assignment is the gate",
  },
  {
    file: "foliplus/js/core/layer/runtime/revisionStore.ts",
    line: 33,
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
    if (site.prefixed) continue;
    if (!allowed.has(keyOf(site))) {
      problems.push(
        `${keyOf(site)}: bare throw needs log.msg(...) or an allowlist reason: ${site.message}`,
      );
    }
  }
  for (const entry of allowlist) {
    if (!sites.some(site => keyOf(site) === keyOf(entry) && !site.prefixed)) {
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

  it("turns RED on a stale allowlist entry", () => {
    const problems = prefixProblems(
      throwSites("probe.ts", 'throw new Error(log.msg("x"));'),
      [{ file: "probe.ts", line: 1, reason: "pure invariant" }],
    );
    expect(problems).toContainEqual(expect.stringContaining("stale allowlist entry"));
  });
});
