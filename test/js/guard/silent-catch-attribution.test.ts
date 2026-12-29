// test/js/guard/silent-catch-attribution - a swallowed error in core/layer is a
// reviewed decision, never an accident.
//
// core/layer is the tier that has to survive a hostile layer: a throwing
// getter, a broken host callback or a malformed persisted rank is caught and
// turned into a value (`false`, `undefined`, `[]`) instead of escaping into the
// map. That containment is deliberate. What is not acceptable is an *unrecorded*
// one: a catch that neither rethrows, nor reports through the module logger, nor
// hands the error to a caller leaves no trace that it ever fired, so a real
// defect looks like an ordinary empty result.
//
// This guard is the structural half of that rule for the whole tier. It parses
// every module under core/layer (never a text match, so a comment or a string
// naming a catch cannot fake a hit), classifies each catch clause by what it
// does with the error, and requires an exact, reasoned entry for every silent
// one. Entries are anchored on the enclosing function, not on a line, so a
// move inside the file does not silently re-point them; a stale entry fails,
// and an unregistered silent catch fails. Both directions are exercised below
// by injected sources, so the guard cannot pass by scanning nothing.
import { enclosing, sourceFile } from "./kit/ast.js";
import { jsRelativeSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** The tier this guard owns. */
const TIER = "core/layer";

/** The logger methods that count as reporting an error. The tier's loggers are
 *  `createLogger` instances, so the method name is the stable part. */
const REPORTING_METHODS = new Set(["msg", "warn", "error", "debug", "info"]);

/** Whether a call reports through a logger (`log.warn(...)`, `this.log.msg(...)`). */
const isReportingCall = (call: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(call.expression) &&
  REPORTING_METHODS.has(call.expression.name.text);

/** Whether an identifier sits in a name position rather than a reference: a
 *  member/property name, a declaration name, a binding element or a
 *  parameter/variable name. Those are not uses of the caught binding, so the
 *  text match must skip them (`obj.e`, `{ e: 1 }`, `function e(){}`) or a
 *  property key hides a real silent catch. */
const isNamePosition = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isPropertyDeclaration(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isClassDeclaration(parent) && parent.name === node) ||
    (ts.isEnumDeclaration(parent) && parent.name === node) ||
    (ts.isTypeAliasDeclaration(parent) && parent.name === node) ||
    (ts.isInterfaceDeclaration(parent) && parent.name === node) ||
    (ts.isTypeParameterDeclaration(parent) && parent.name === node) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isImportSpecifier(parent) && parent.name === node) ||
    (ts.isExportSpecifier(parent) && parent.name === node)
  );
};

/** Whether a catch clause swallows its error: no rethrow, no logger report and
 *  no use of the caught binding (so it cannot leave through a return value or a
 *  port either). A bindingless `catch {}` that only returns a fallback is the
 *  canonical silent form this guard exists for.
 *
 *  The caught binding is matched by binding identity, not by text: an inner
 *  declaration of the same name (a shadowing parameter, local, nested catch or
 *  function) is not the caught error, so a `catch (e) { const f = (e) => e.x; }`
 *  that ignores the error must still read as silent. */
const swallows = (clause: ts.CatchClause): boolean => {
  const binding = clause.variableDeclaration?.name;
  const caught =
    binding !== undefined && ts.isIdentifier(binding) ? binding.text : null;
  let rethrows = false;
  let reports = false;
  let usesError = false;
  // Scope stack: each entry holds the names declared in that scope. A name is
  // the caught binding only when no scope between the use and the catch
  // redeclares it; the catch binding itself is the source, not a shadow.
  const scopes: Set<string>[] = [new Set()];
  const isCaughtBinding = (name: string): boolean => {
    if (name !== caught) return false;
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      if (scopes[index].has(name)) return false;
    }
    return true;
  };
  const visit = (node: ts.Node): void => {
    const pushesScope =
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isCaseBlock(node) ||
      ts.isModuleBlock(node);
    if (pushesScope) scopes.push(new Set());
    if (ts.isVariableDeclaration(node)) {
      // The catch binding is the source, not a shadow; every other declaration
      // (a nested catch, a local, a parameter) shadows the caught name.
      if (node !== clause.variableDeclaration && ts.isIdentifier(node.name)) {
        scopes[scopes.length - 1].add(node.name.text);
      }
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      scopes[scopes.length - 1].add(node.name.text);
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isInterfaceDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      scopes[scopes.length - 1].add(node.name.text);
    }
    if (ts.isThrowStatement(node)) rethrows = true;
    else if (ts.isCallExpression(node) && isReportingCall(node)) reports = true;
    else if (
      caught !== null &&
      ts.isIdentifier(node) &&
      isCaughtBinding(node.text) &&
      !isNamePosition(node)
    ) {
      // The binding's own declaration is not a use.
      if (node !== binding) usesError = true;
    }
    ts.forEachChild(node, visit);
    if (pushesScope) scopes.pop();
  };
  for (const statement of clause.block.statements) visit(statement);
  return !rethrows && !reports && !usesError;
};

/** One catch clause's site: the module and the function that owns it. Anchoring
 *  on the function keeps the entry alive across line moves inside that function
 *  and still points a reader at the exact place. */
const siteOf = (file: string, clause: ts.CatchClause, sf: ts.SourceFile): string =>
  `${file}#${enclosing(clause, sf)}`;

/** Every silent catch in one source, plus the tier's total catch count so the
 *  caller can prove the scan saw real code. */
const scanSource = (
  file: string,
  source: string,
): { silent: string[]; catches: number } => {
  const sf = sourceFile(file, source);
  const silent: string[] = [];
  let catches = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCatchClause(node)) {
      catches += 1;
      if (swallows(node)) silent.push(siteOf(file, node, sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { silent, catches };
};

/** Every silent catch in the tier, as `file#owner` sites. */
const tierScan = (
  sources: ReadonlyMap<string, string>,
): { silent: string[]; catches: number; files: number } => {
  const silent: string[] = [];
  let catches = 0;
  let files = 0;
  for (const [file, source] of sources) {
    if (!file.startsWith(`${TIER}/`)) continue;
    files += 1;
    const scan = scanSource(file, source);
    silent.push(...scan.silent);
    catches += scan.catches;
  }
  return { silent: silent.sort(), catches, files };
};

/** A reviewed silent catch: an exact site and why nothing is recorded there. */
type Exemption = {
  readonly site: string;
  readonly reason: string;
};

/** The reviewed silent catches. Every row is a containment decision that
 *  belongs to the tier's hostile-input contract; a row that no longer matches a
 *  silent catch is RED, so this list cannot drift into decoration. */
const SILENT_ALLOWED: readonly Exemption[] = [
  {
    site: "core/layer/command/effect.ts#runEffects",
    reason:
      "the repair port is foreign code: a repair that throws must not strand the remaining effect tail, and the failure itself is attributed by the port (the controller logs it)",
  },
  {
    site: "core/layer/model/order.ts#isValidRank",
    reason:
      "a persisted rank may be any string; the key parser throwing IS the answer, so the false return is the result rather than a lost error",
  },
  {
    site: "core/layer/runtime/filterRuntime.ts#reportError",
    reason:
      "the map's onError hook is foreign code; a throwing diagnostic hook must not escape back into the plugin that just reported a failure",
  },
  {
    site: "core/layer/runtime/safeRead.ts#safeRead",
    reason:
      "the tier's shared hostile-read guard: a throwing getter reads as undefined, the documented 'this host has no such fact' answer",
  },
  {
    site: "core/layer/runtime/walkLeaf.ts#directChildren",
    reason:
      "a walk is a query, not a write: a throwing eachLayer callback or _layers getter contributes no children instead of aborting the caller",
  },
  {
    site: "core/layer/runtime/walkLeaf.ts#isGroupNode",
    reason:
      "probing a hostile node for eachLayer must not throw; 'not a group' is the correct reading of a throwing property access",
  },
  {
    site: "core/layer/runtime/walkLeaf.ts#safeGroupLike",
    reason:
      "the same hostile-node contract for the group predicate: an unreadable node reads as not group-like instead of aborting the walk",
  },
];

/** Violations: an unregistered silent catch, a stale row, or a row without a
 *  reason. Pure, so the injected cases below judge through the same predicate. */
const attributionProblems = (
  silent: readonly string[],
  allowed: readonly Exemption[] = SILENT_ALLOWED,
): string[] => {
  const problems: string[] = [];
  const registered = new Map<string, Exemption>();
  for (const entry of allowed) {
    if (entry.reason.trim().length === 0) {
      problems.push(`${entry.site}: needs a reason`);
    }
    const seen = registered.get(entry.site);
    if (seen !== undefined) {
      problems.push(`${entry.site}: registered twice`);
    }
    registered.set(entry.site, entry);
  }
  for (const site of silent) {
    if (!registered.has(site)) {
      problems.push(
        `${site}: silent catch - rethrow, report through the module logger, or register a reason`,
      );
    }
  }
  // Count per site instead of deduping: a registered site is allowed exactly
  // ONE silent catch (the exemption is written for that one containment
  // decision), so a second silent catch at the same site is a new un-reviewed
  // decision and must not hide behind the first.
  const found = new Map<string, number>();
  for (const site of silent) found.set(site, (found.get(site) ?? 0) + 1);
  for (const entry of allowed) {
    const count = found.get(entry.site) ?? 0;
    if (count === 0) {
      problems.push(`${entry.site}: stale - no silent catch at this site`);
    } else if (count > 1) {
      problems.push(
        `${entry.site}: ${count} silent catches - one exemption covers exactly one decision`,
      );
    }
  }
  return problems;
};

describe("a silent catch in core/layer is a reviewed decision", () => {
  const sources = jsRelativeSources(process.cwd());
  const scan = tierScan(sources);

  it("scans the tier instead of an empty match", () => {
    expect(scan.files).toBeGreaterThan(50);
    expect(scan.catches).toBeGreaterThan(10);
    // The hostile-input readers must be in the walk, or the count above is
    // satisfied by files this guard never looks at.
    for (const file of [
      `${TIER}/runtime/walkLeaf.ts`,
      `${TIER}/runtime/safeRead.ts`,
      `${TIER}/command/effect.ts`,
    ]) {
      expect(sources.has(file), file).toBe(true);
    }
  });

  it("attributes every silent catch to a reviewed reason", () => {
    expect(attributionProblems(scan.silent)).toEqual([]);
  });

  it("turns RED on a silent catch, and only on a silent one", () => {
    const probe = (source: string): string[] =>
      attributionProblems(scanSource("probe.ts", source).silent, []);
    expect(probe("const f = () => { try { g(); } catch { return null; } };")).toEqual([
      "probe.ts#f: silent catch - rethrow, report through the module logger, or register a reason",
    ]);
    // The three ways an error stays attributable: rethrow, report, or hand the
    // binding on. None of them may be flagged.
    expect(probe("const f = () => { try { g(); } catch (e) { throw e; } };")).toEqual(
      [],
    );
    expect(
      probe("const f = () => { try { g(); } catch (e) { log.warn(e); } };"),
    ).toEqual([]);
    expect(
      probe("const f = () => { try { g(); } catch (e) { return { ok: false, e }; } };"),
    ).toEqual([]);
  });

  it("treats a binding used only as an object key as silent (RED)", () => {
    // `e` appears only as an object key (`e: 1`), never as a reference to the
    // caught binding: a text-only match counts the key as a use and hides the
    // catch. The key position must not be a use.
    expect(
      attributionProblems(
        scanSource(
          "probe.ts",
          "const f = () => { try { g(); } catch (e) { return { ok: false, e: 1 }; } };",
        ).silent,
        [],
      ),
    ).toEqual([
      "probe.ts#f: silent catch - rethrow, report through the module logger, or register a reason",
    ]);
  });

  it("treats a binding shadowed by an inner declaration as silent (RED)", () => {
    // A text-only match reads an inner `e` (a nested arrow's parameter) as a use
    // of the caught binding and hides the catch; the shadow is not the caught
    // error, so a catch that only uses the shadow must read as silent.
    expect(
      attributionProblems(
        scanSource(
          "probe.ts",
          "const f = () => { try { g(); } catch (e) { return { ok: false, e: (e: number) => e + 1 }; } };",
        ).silent,
        [],
      ),
    ).toEqual([
      "probe.ts#f: silent catch - rethrow, report through the module logger, or register a reason",
    ]);
  });

  it("turns RED on a stale or reasonless registry row", () => {
    expect(
      attributionProblems([], [{ site: "core/layer/retired.ts#gone", reason: "gone" }]),
    ).toEqual(["core/layer/retired.ts#gone: stale - no silent catch at this site"]);
    expect(
      attributionProblems(["probe.ts#f"], [{ site: "probe.ts#f", reason: "  " }]),
    ).toEqual(["probe.ts#f: needs a reason"]);
  });

  it("turns RED on a second silent catch at one registered site", () => {
    // One exemption is written for one containment decision; a second silent
    // catch in the same function must not be hidden by the dedup.
    expect(
      attributionProblems(
        ["probe.ts#f", "probe.ts#f"],
        [{ site: "probe.ts#f", reason: "one reviewed decision" }],
      ),
    ).toEqual([
      "probe.ts#f: 2 silent catches - one exemption covers exactly one decision",
    ]);
  });
});
