// test/js/guard/module-strong-map - module-level strong maps do not key on runtime objects.
//
// A module-scope `Map`/`Set` lives as long as the module (page or control
// instance) and keeps every key strongly referenced. When the key is a runtime
// object (a LayerUI, a style owner, an L.Map, a DOM node), closing the owning
// control never frees the entry: the map is the leak. `WeakMap`/`WeakSet` is
// the reviewed pattern for those keys (they are read by key only).
//
// The object-key vocabulary is not hand-guessed: it is the set of key types the
// tree itself already uses as weak keys, plus a small seed of host objects that
// cannot appear as weak keys in this tree. A strong map keyed by one of those
// types must be allowlisted with a reason (proved bounded) or changed to a weak
// container. Strong maps with value keys (string, number, literal unions) are
// untouched.
//
// Covered declaration forms (each with its own RED below):
//   1. `const x = new Map<T, ...>()` - explicit type arguments;
//   2. `const x: Map<T, ...> = ...` - a variable annotation (ReadonlyMap/Set too);
//   3. `const x = createMap()` - a same-file factory (arrow, function expression
//      or function declaration), resolved by its return type or returned value;
//   4. `class C { static x = new Map<T, ...>() }` - module-level class static fields;
//   5. nested literals - `const holder = { x: new Map<T, ...>() }` / arrays,
//      wrapped `Object.freeze(...)`, `as`/`satisfies`/parenthesized forms;
//   6. an IIFE result held at module level - `(() => new Map<T, ...>())()` /
//      `(function () { return ... })()`, arguments and `as` handled, while an
//      IIFE inside a callback stays out (function boundary).
//
// Scope limit (recorded, not silently weakened): a map built inside a function
// body and returned indirectly across modules, or typed only through an
// imported alias the scan cannot see, stays out of scope. The scan deliberately
// stops at function boundaries for nested forms: a container created inside a
// callback is not proven module-retained.
import { sourceFile } from "./kit/ast.js";
import { walkProductionTs } from "./kit/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();

/** Host object types that are never declared as weak keys in this tree but are
 *  still runtime objects; a strong map keyed by one of them is the same leak. */
const SEED_OBJECT_KEYS: readonly string[] = [
  "L.Map",
  "HTMLElement",
  "HTMLCanvasElement",
  "Element",
  "Node",
];

const CONTAINERS = new Set([
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "ReadonlyMap",
  "ReadonlySet",
]);

const isWeak = (kind: string): boolean => kind === "WeakMap" || kind === "WeakSet";

type Hit = { readonly file: string; readonly key: string; readonly kind: string };

type Container = { readonly kind: string; readonly key: string };

/** Strip the wrappers that do not change the value's container. */
const unwrap = (expr: ts.Expression): ts.Expression => {
  let node = expr;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
};

/** The container a type node names, with its first type argument. */
const containerOfType = (type: ts.TypeNode | undefined): Container | null => {
  if (!type || !ts.isTypeReferenceNode(type)) return null;
  const kind = type.typeName.getText();
  if (!CONTAINERS.has(kind)) return null;
  const key = type.typeArguments?.[0];
  return key ? { kind, key: key.getText() } : null;
};

type Factory = {
  readonly node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
};

/** Every same-file callable declaration, grouped by name. A list, not one entry
 *  per name: a function declaration and a const arrow (or an overload signature
 *  and its implementation) can share a name, and keeping only the last would
 *  silently lose a return shape. Only module-level ones: a factory nested in
 *  another function is not a module-level source. */
const factoriesOf = (sf: ts.SourceFile): Map<string, Factory[]> => {
  const out = new Map<string, Factory[]>();
  const add = (name: string, node: Factory["node"]): void => {
    const list = out.get(name);
    if (list) list.push({ node });
    else out.set(name, [{ node }]);
  };
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      add(statement.name.text, statement);
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      const init = unwrap(declaration.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        add(declaration.name.text, init);
      }
    }
  }
  return out;
};

/** The container a callable returns: its declared return type first, then the
 *  body (concise arrow or block return). Shared by named factories and IIFEs. */
const containerOfFunction = (
  node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  factories: Map<string, Factory[]>,
  depth: number,
): Container | null => {
  const declared = node.type;
  const fromType = declared ? containerOfType(declared) : null;
  if (fromType) return fromType;
  const body = node.body;
  if (!body) return null;
  if (ts.isBlock(body)) return containerOfReturn(body, factories, depth + 1);
  return containerOfValue(body, factories, depth + 1);
};

/** First container returned by a block body, staying out of nested functions. */
const containerOfReturn = (
  body: ts.Block,
  factories: Map<string, Factory[]>,
  depth: number,
): Container | null => {
  let found: Container | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) {
      found = containerOfValue(node.expression, factories, depth + 1);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
};

/** The container a value expression constructs, if statically visible. */
const containerOfValue = (
  expr: ts.Expression,
  factories: Map<string, Factory[]>,
  depth = 0,
): Container | null => {
  if (depth > 3) return null; // a factory cycle is not an answer
  const node = unwrap(expr);
  if (ts.isNewExpression(node)) {
    const kind = node.expression.getText();
    if (!CONTAINERS.has(kind)) return null;
    const key = node.typeArguments?.[0];
    return key ? { kind, key: key.getText() } : null;
  }
  if (!ts.isCallExpression(node)) return null;
  // Object.freeze(new Map(...)) keeps the container.
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "freeze" &&
    node.arguments[0]
  ) {
    return containerOfValue(node.arguments[0], factories, depth + 1);
  }
  // IIFE: the call result is the function's return, however it is parenthesized.
  const callee = unwrap(node.expression);
  if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
    return containerOfFunction(callee, factories, depth + 1);
  }
  if (!ts.isIdentifier(node.expression)) return null;
  const candidates = factories.get(node.expression.text);
  if (!candidates) return null;
  // Every declaration with that name is tried; the first visible return shape
  // wins (a list, so a same-name pair never overwrites one another).
  for (const factory of candidates) {
    const found = containerOfFunction(factory.node, factories, depth + 1);
    if (found) return found;
  }
  return null;
};

/** True when a class member carries the `static` modifier. */
const isStatic = (member: ts.ClassElement): boolean =>
  ts.canHaveModifiers(member) &&
  (ts.getModifiers(member) ?? []).some(m => m.kind === ts.SyntaxKind.StaticKeyword);

/**
 * Every module-level strong container declaration in one source, in all the
 * covered forms. Pure over its input, so an injected source proves each RED.
 */
const scanSource = (file: string, src: string): Hit[] => {
  const sf = sourceFile(file, src);
  const factories = factoriesOf(sf);
  const hits = new Map<string, Hit>();
  const record = (container: Container | null): void => {
    if (!container) return;
    const hit = { file, ...container };
    hits.set(`${hit.file}|${hit.kind}|${hit.key}`, hit);
  };

  /** Nested containers inside a module-level initializer, stopping at a
   *  function boundary (a map built in a callback is not proven retained). */
  const collectNested = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
        record(containerOfFunction(callee, factories, 0));
        // The IIFE body is a function boundary: nothing inside it is
        // module-retained by itself, and the result was just recorded.
        return;
      }
    }
    if (ts.isNewExpression(node)) {
      const kind = node.expression.getText();
      const key = node.typeArguments?.[0];
      if (CONTAINERS.has(kind) && key) record({ kind, key: key.getText() });
    }
    ts.forEachChild(node, collectNested);
  };

  const scanField = (
    type: ts.TypeNode | undefined,
    init: ts.Expression | undefined,
  ) => {
    record(containerOfType(type));
    if (init) {
      record(containerOfValue(init, factories));
      collectNested(init);
    }
  };

  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        scanField(declaration.type, declaration.initializer);
      }
    }
    if (ts.isClassDeclaration(statement)) {
      for (const member of statement.members) {
        if (!ts.isPropertyDeclaration(member) || !isStatic(member)) continue;
        scanField(member.type, member.initializer);
      }
    }
  }
  return [...hits.values()];
};

type Allowance = { file: string; key: string; reason: string };

/** Reviewed strong containers whose object key is proved bounded by emptying.
 *  Exact file + key: a stale entry is a failure, and a second file with the
 *  same key is a new review. */
const ALLOWED: readonly Allowance[] = [
  {
    file: "foliplus/js/control/LayerControl/ui/style/styleBag.ts",
    key: "StyleApplyOwner",
    reason:
      "pending style boxes are iterated by ownersToSweep (a weak map cannot enumerate); compactOwner deletes the owner entry as soon as its last box is gone, so a torn-down UI leaves no scope behind",
  },
  {
    file: "foliplus/js/ui/panel/rowPanel.ts",
    key: "HTMLElement",
    reason:
      "open row panels keyed by their anchor row and iterated for teardown; closing a row deletes its entry (:341) and the teardown loop drops the rest (:287-289), so it is bounded by open panels",
  },
  {
    file: "foliplus/js/ui/slider/bubble.ts",
    key: "HTMLElement",
    reason:
      "page-level live (bubbles) and parked (pendingHide) slider bubbles, both iterated on scroll/hide; hideAnchor deletes both (:141,:148) and a re-show clears the parked entry (:120,:209), bounding them by visible bubbles plus the 150ms fade window",
  },
];

const keyOf = (entry: { file: string; key: string }): string =>
  `${entry.file}|${entry.key}`;

const strongMapProblems = (
  hits: readonly Hit[],
  allowed: readonly Allowance[] = ALLOWED,
): string[] => {
  const objectKeys = new Set<string>(SEED_OBJECT_KEYS);
  for (const hit of hits) {
    if (isWeak(hit.kind)) objectKeys.add(hit.key);
  }
  const allowedKeys = new Set(allowed.map(keyOf));
  const problems: string[] = [];
  for (const hit of hits) {
    if (isWeak(hit.kind)) continue;
    if (!objectKeys.has(hit.key)) continue;
    if (allowedKeys.has(keyOf(hit))) continue;
    problems.push(
      `${hit.file}: ${hit.kind}<${hit.key}, ...> holds runtime objects strongly - use WeakMap/WeakSet or an allowlist reason`,
    );
  }
  for (const entry of allowed) {
    if (!hits.some(hit => keyOf(hit) === keyOf(entry))) {
      problems.push(
        `${entry.file}: stale allowance for ${entry.key} - no such container any more`,
      );
    }
  }
  return problems;
};

describe("module-level strong maps keyed by runtime objects", () => {
  it("scans the real production tree with no unallowed object-keyed map", () => {
    const hits = walkProductionTs(join(REPO, "foliplus/js")).flatMap(file =>
      scanSource(
        file.slice(REPO.length + 1).replaceAll("\\", "/"),
        readFileSync(file, "utf8"),
      ),
    );
    // Anti-vacuous: the walk really saw the containers (and the weak ones that
    // build the object-key vocabulary).
    expect(hits.length).toBeGreaterThan(20);
    expect(hits.some(hit => isWeak(hit.kind))).toBe(true);
    expect(strongMapProblems(hits)).toEqual([]);
  });

  it("turns RED on a strong map keyed by a runtime object", () => {
    const injected = scanSource(
      "probe.ts",
      `const weak = new WeakMap<ProbeOwner, string>();
       const strong = new Map<ProbeOwner, string>();`,
    );
    expect(strongMapProblems(injected, [])).toHaveLength(1);
    expect(strongMapProblems(injected, [])[0]).toContain("probe.ts");
    // A value-keyed map is not this guard's subject.
    const values = scanSource(
      "probe.ts",
      `const byId = new Map<string, number>();
       const weak = new WeakMap<ProbeOwner, string>();`,
    );
    expect(strongMapProblems(values, [])).toEqual([]);
  });

  it("turns RED on a variable annotation without type arguments", () => {
    const hits = scanSource(
      "probe.ts",
      `const annotated: Map<ProbeOwner, string> = new Map();
       const readOnly: ReadonlyMap<ProbeOwner, string> = new Map();
       const weak: WeakMap<ProbeOwner, string> = new WeakMap();
       const values: Map<string, number> = new Map();`,
    );
    // Two strong annotations with object keys, one weak, one value-keyed.
    expect(hits).toHaveLength(4);
    expect(hits.filter(h => h.kind === "WeakMap")).toHaveLength(1);
  });

  it("turns RED on a same-file factory return", () => {
    const viaArrow = scanSource(
      "probe.ts",
      `const createMap = () => new Map<ProbeOwner, string>();
       const held = createMap();`,
    );
    expect(viaArrow.map(h => h.kind)).toContain("Map");
    const viaReturnType = scanSource(
      "probe.ts",
      `function createMap(): Map<ProbeOwner, string> { return new Map(); }
       const held = createMap();`,
    );
    expect(viaReturnType.map(h => h.kind)).toContain("Map");
    // A factory that returns a weak container only feeds the vocabulary.
    const weakFactory = scanSource(
      "probe.ts",
      `const create = () => new WeakMap<ProbeOwner, string>();
       const held = create();`,
    );
    expect(strongMapProblems(weakFactory, [])).toEqual([]);
  });

  it("keeps every same-name factory declaration", () => {
    // Overload signature + implementation: a name-keyed map keeps only the
    // last declaration, losing the signature's Map return type.
    const overloads = scanSource(
      "probe.ts",
      `function create(): Map<ProbeOwner, string>;
       function create() { return new Map(); }
       const held = create();`,
    );
    expect(overloads.map(h => h.kind)).toContain("Map");
    // A function declaration and a const arrow with one name cannot coexist in
    // valid TS; the overload pair above is the real same-name shape, and the
    // list keeps the signature's answer even though the implementation follows.
  });

  it("turns RED on an IIFE result held at module level", () => {
    const hits = scanSource(
      "probe.ts",
      `const arrow = (() => new Map<ProbeOwner, string>())();
       const fn = (function () { return new Set<ProbeOwner>(); })();
       const casted = ((() => new Map<CastOwner, string>()) as () => Map<CastOwner, string>)();
       const withArg = ((prefix: string) => new Map<ArgOwner, string>())("x");
       const nested = { cache: (() => new Map<NestedOwner, string>())() };`,
    );
    expect(hits.map(h => h.kind).sort()).toEqual(["Map", "Map", "Map", "Map", "Set"]);
    // An IIFE inside a callback is not module-retained: the scan stops at the
    // outer function boundary.
    const callback = scanSource(
      "probe.ts",
      `const later = () => (() => new Map<LocalOwner, string>())();`,
    );
    expect(callback).toEqual([]);
  });

  it("turns RED on a class static field", () => {
    const hits = scanSource(
      "probe.ts",
      `class Probe {
         static cache = new Map<ProbeOwner, string>();
         static weak = new WeakMap<ProbeOwner, string>();
         cache = new Map<ProbeOwner, string>();
       }`,
    );
    // The instance field is not module-level; only the two static fields count.
    expect(hits).toHaveLength(2);
    expect(hits.some(h => h.kind === "Map")).toBe(true);
    expect(hits.some(h => h.kind === "WeakMap")).toBe(true);
  });

  it("turns RED on a nested literal or a frozen wrapper", () => {
    const nested = scanSource(
      "probe.ts",
      `const holder = { cache: new Map<ProbeOwner, string>() };
       const list = [new Set<ProbeOwner>()];
       const frozen = Object.freeze(new Map<FrozenOwner, string>());`,
    );
    expect(nested.map(h => h.kind).sort()).toEqual(["Map", "Map", "Set"]);
    // A container created inside a callback is not proven module-retained.
    const callback = scanSource(
      "probe.ts",
      `const later = () => new Map<ProbeOwner, string>();`,
    );
    expect(callback).toEqual([]);
  });

  it("turns RED on a stale allowance", () => {
    expect(
      strongMapProblems(
        scanSource("probe.ts", `const weak = new WeakMap<ProbeOwner, string>();`),
        [{ file: "gone.ts", key: "ProbeOwner", reason: "injected stale row" }],
      ),
    ).toEqual([expect.stringContaining("stale allowance")]);
  });
});
