// test/js/guard/shared/multiWriteStorage - auto-discovers persistent storages
// written by more than one enclosing function and requires each one to declare
// a single commit funnel, a revision gate, or a precise exemption.
//
// The manual derived-cache table only knows what someone remembered to add.
// This scanner walks the production AST instead: a field, module binding or
// closure cell that two functions can write is exactly the shape a second
// representation grows in, so it must be declared with one of the three
// dispositions below. A declaration is count-exact: a storage that stops being
// multi-write (or disappears) leaves a stale entry and fails, so the table
// cannot rot into a list of things that used to be true.
//
// Discovery is deliberately an UNDER-approximation. It counts:
//   - `this.X` instance fields, module-level bindings, closure cells captured
//     by a function other than the one that declares them, and one-level
//     properties of those (`state.X`);
//   - writes: plain and compound assignments, element writes, ++/--, `delete`,
//     and mutating container calls (set/add/push/splice/delete/clear/...).
// It does NOT count:
//   - constructor and top-level initializers as producers: a field initialized
//     once and mutated by one method is a lifecycle pair, not a mirror;
//   - reset-only writes (null/undefined/false/0/""/empty container, clear or
//     delete) as producers: a reset is an invalidation, not a second source of
//     the value;
//   - parameters, per-call locals, and properties of per-call locals;
//   - writes through aliases (`const c = this.cache; c.set(...)`), destructuring,
//     `Object.assign`, or a callback whose registering method hides the real
//     owner (the enclosing helper attributes it to that method).
// The hit count is therefore a lower bound, and a declaration is an explicit
// audit of every hit - not a proof that no other mirror exists.
import { enclosing } from "./derivedCaches.js";
import { walkProductionTs } from "./source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** The production tree this guard speaks for: the audit's scan surface. Root
 *  files, `ui/`, `runtime/`, `style/` and `type/` are outside it; widening the
 *  surface is a follow-up, not a silent hole (the boundary is stated here). */
const SCANNED_DIRS = [
  "foliplus/js/core/",
  "foliplus/js/control/",
  "foliplus/js/platform/",
] as const;

/** One write to one storage, attributed to the function that lexically owns it. */
type StorageWrite = {
  readonly line: number;
  readonly writer: string;
  /** False when the write only resets the storage (see the header). */
  readonly productive: boolean;
};

/** Every persistent write of one storage in one file, after scope resolution. */
type StorageRecord = {
  readonly file: string;
  /** Source expression, scope-qualified when the binding is a closure cell. */
  readonly storage: string;
  /** Class names that wrote a `this.X` storage; more than one is ambiguous. */
  readonly owners: readonly string[];
  readonly writes: readonly StorageWrite[];
  /** Every enclosing function that writes it, initializers included. */
  readonly writers: readonly string[];
  /** The writers with at least one non-reset write (see the header). */
  readonly producers: readonly string[];
  /** True when one label resolved to two declarations; the label must be
   *  disambiguated before it can be declared. */
  readonly ambiguous: boolean;
};

/** A storage that two or more functions can give a value to. */
type MultiWriteHit = StorageRecord & { readonly producers: readonly string[] };

type BindingKind = "this" | "module" | "function" | "param";

type Binding = {
  readonly kind: BindingKind;
  /** How the storage is named in the declaration table. */
  readonly label: string;
  /** The function that declares a closure cell (undefined at module scope). */
  readonly declFn?: string;
  /** Identity of the declaration, for label-collision detection. */
  readonly id: string;
};

type Scope = { readonly fn?: string; readonly names: Map<string, Binding> };

const storageKey = (entry: { file: string; storage: string }): string =>
  `${entry.file}|${entry.storage}`;

const ASSIGNMENT = /^(=|[+\-*/|&^]?=|\*\*=|\?\?=|&&=|\|\|=)$/;

/** Calls that mutate their receiver; delete/clear only reset it. */
const MUTATORS = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

/** A write whose right-hand side is an empty value: the storage loses its
 *  content instead of gaining a second source. */
const isReset = (rhs: ts.Expression): boolean => {
  if (rhs.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(rhs)) {
    return rhs.text === "undefined";
  }
  if (
    rhs.kind === ts.SyntaxKind.TrueKeyword ||
    rhs.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isNumericLiteral(rhs) ||
    ts.isStringLiteral(rhs)
  ) {
    return true;
  }
  if (ts.isNewExpression(rhs)) {
    return rhs.arguments === undefined || rhs.arguments.length === 0;
  }
  if (ts.isArrayLiteralExpression(rhs)) return rhs.elements.length === 0;
  if (ts.isObjectLiteralExpression(rhs)) return rhs.properties.length === 0;
  return false;
};

type WriteTarget = { readonly target: ts.Expression; readonly productive: boolean };

/** The storage expression one AST node writes, and whether it gives it a value. */
const writeTargetOf = (node: ts.Node): WriteTarget | null => {
  if (ts.isBinaryExpression(node) && ASSIGNMENT.test(node.operatorToken.getText())) {
    const plainAssign = node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    return { target: node.left, productive: !plainAssign || !isReset(node.right) };
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text;
    if (!MUTATORS.has(method)) return null;
    return {
      target: node.expression.expression,
      productive: method !== "delete" && method !== "clear",
    };
  }
  if (ts.isDeleteExpression(node)) {
    return { target: node.expression, productive: false };
  }
  if (
    (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return { target: node.operand, productive: true };
  }
  return null;
};

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

const isFunctionLike = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isConstructorDeclaration(node);

/** The name a function-like node is known by: its own name, or the binding it
 *  is assigned to (a const-arrow helper, an object-literal callback). */
const functionName = (node: ts.Node, sf: ts.SourceFile): string => {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const name = (node as { name?: ts.Node | null }).name;
  if (name) return name.getText(sf);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyAssignment(parent)) return parent.name.getText(sf);
  return "(anonymous)";
};

/** Class property names, so a `this.X` label is disambiguated only when two
 *  classes in the same file declare the same field. */
const classFieldOwners = (sf: ts.SourceFile): Map<string, Set<string>> => {
  const owners = new Map<string, Set<string>>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) {
      const className = node.name.text;
      for (const member of node.members) {
        if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
          const set = owners.get(member.name.text) ?? new Set<string>();
          set.add(className);
          owners.set(member.name.text, set);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return owners;
};

/** Scope-aware scan of one source file into persistent storage records. */
const scanFile = (file: string, source: string): StorageRecord[] => {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const fieldOwners = classFieldOwners(sf);
  const scopes: Scope[] = [{ names: new Map() }];
  const classStack: string[] = [];
  const aggregated = new Map<
    string,
    {
      binding: Binding;
      owners: Set<string>;
      bindingIds: Set<string>;
      writes: StorageWrite[];
    }
  >();
  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const nearestFn = (): string | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const fn = scopes[i].fn;
      if (fn !== undefined) return fn;
    }
    return undefined;
  };
  const pushScope = (fn?: string): void => {
    scopes.push({ fn, names: new Map() });
  };
  const popScope = (): void => {
    scopes.pop();
  };
  const bind = (name: string, binding: Binding): void => {
    scopes[scopes.length - 1].names.set(name, binding);
  };
  const lookup = (name: string): Binding | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const binding = scopes[i].names.get(name);
      if (binding) return binding;
    }
    return undefined;
  };

  const storageOf = (
    target: ts.Expression,
  ): { binding: Binding; label: string; owner?: string } | null => {
    const node = unwrap(target);
    if (ts.isIdentifier(node)) {
      const binding = lookup(node.text);
      return binding ? { binding, label: binding.label } : null;
    }
    if (ts.isElementAccessExpression(node)) return storageOf(node.expression);
    if (!ts.isPropertyAccessExpression(node)) return null;
    const base = unwrap(node.expression);
    if (base.kind === ts.SyntaxKind.ThisKeyword) {
      const owner = classStack[classStack.length - 1];
      const qualified =
        owner !== undefined && (fieldOwners.get(node.name.text)?.size ?? 0) > 1;
      const label = qualified
        ? `${owner}.this.${node.name.text}`
        : `this.${node.name.text}`;
      return {
        binding: { kind: "this", label, id: `${owner ?? "this"}::${label}` },
        label,
        owner,
      };
    }
    if (ts.isIdentifier(base)) {
      const binding = lookup(base.text);
      return binding ? { binding, label: `${binding.label}.${node.name.text}` } : null;
    }
    // A deeper chain (`this.list.length`, `state.values.size`) writes into the
    // nearest recognised storage, not a new one.
    return storageOf(base);
  };

  const record = (target: ts.Expression, productive: boolean, node: ts.Node): void => {
    const found = storageOf(target);
    if (!found) return;
    const writer = enclosing(node, sf);
    const entry = aggregated.get(found.label) ?? {
      binding: found.binding,
      owners: new Set<string>(),
      bindingIds: new Set<string>(),
      writes: [],
    };
    if (found.owner !== undefined) entry.owners.add(found.owner);
    entry.bindingIds.add(found.binding.id);
    entry.writes.push({ line: lineOf(node), writer, productive });
    aggregated.set(found.label, entry);
  };

  const visit = (node: ts.Node): void => {
    let pushed = false;
    if (isFunctionLike(node)) {
      pushScope(functionName(node, sf));
      pushed = true;
      const parameters = (node as ts.FunctionLikeDeclaration).parameters ?? [];
      for (const parameter of parameters) {
        if (!ts.isIdentifier(parameter.name)) continue;
        const fn = nearestFn();
        bind(parameter.name.text, {
          kind: "param",
          label: `${fn ?? "(anonymous)"}::${parameter.name.text}`,
          declFn: fn,
          id: `${parameter.getStart(sf)}`,
        });
      }
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      classStack.push(node.name?.text ?? "(anonymous class)");
      pushScope();
      pushed = true;
    } else if (
      ts.isBlock(node) ||
      ts.isModuleBlock(node) ||
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isCaseBlock(node) ||
      ts.isCatchClause(node)
    ) {
      pushScope();
      pushed = true;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const fn = nearestFn();
      bind(node.name.text, {
        kind: fn === undefined ? "module" : "function",
        label: fn === undefined ? node.name.text : `${fn}::${node.name.text}`,
        declFn: fn,
        id: `${node.getStart(sf)}`,
      });
    }
    const write = writeTargetOf(node);
    if (write) record(write.target, write.productive, node);
    ts.forEachChild(node, visit);
    if (pushed) {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) classStack.pop();
      popScope();
    }
  };
  visit(sf);

  const out: StorageRecord[] = [];
  for (const [storage, entry] of aggregated) {
    const writers = [...new Set(entry.writes.map(write => write.writer))];
    const producers = writers.filter(
      writer =>
        writer !== "constructor" &&
        writer !== "(top-level)" &&
        entry.writes.some(write => write.writer === writer && write.productive),
    );
    const binding = entry.binding;
    const persistent =
      binding.kind === "this" ||
      binding.kind === "module" ||
      (binding.kind === "function" &&
        writers.some(
          writer =>
            writer !== binding.declFn &&
            writer !== "constructor" &&
            writer !== "(top-level)",
        ));
    if (!persistent) continue;
    out.push({
      file,
      storage,
      owners: [...entry.owners],
      writes: [...entry.writes].sort((a, b) => a.line - b.line),
      writers,
      producers,
      ambiguous: entry.bindingIds.size > 1,
    });
  }
  return out;
};

/** Every persistent storage in the scanned production tree, sorted. */
const scanStorages = (sources: Readonly<Record<string, string>>): StorageRecord[] =>
  Object.entries(sources)
    .flatMap(([file, source]) => scanFile(file, source))
    .sort((a, b) => storageKey(a).localeCompare(storageKey(b)));

/** The storages two or more functions can give a value to. */
const multiWriteHits = (records: readonly StorageRecord[]): MultiWriteHit[] =>
  records.filter(record => record.producers.length >= 2);

/** Production sources under the scanned directories, keyed repo-relative. */
const scannedSources = (root: string): Record<string, string> => {
  const sources: Record<string, string> = {};
  for (const absolute of walkProductionTs(join(root, "foliplus/js"))) {
    const rel = relative(root, absolute).replace(/\\/g, "/");
    if (!SCANNED_DIRS.some(prefix => rel.startsWith(prefix))) continue;
    sources[rel] = readFileSync(absolute, "utf8");
  }
  return sources;
};

export { SCANNED_DIRS, multiWriteHits, scannedSources, scanStorages, storageKey };
export type { MultiWriteHit, StorageRecord, StorageWrite };
