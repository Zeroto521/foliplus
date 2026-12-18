// test/js/guard/shared/leafletClassRefs — Leaflet geometry-class references and their local aliases.
//
// One AST answer to "does this module name a Leaflet geometry class directly,
// through L["Marker"] / window.L.Marker, or through a local alias?" so the
// geometry single-source guard and any future guard share the same reading.
// The alias closure is deliberately intra-file and lexical: direct bindings,
// plain assignments, destructuring and named-function returns. A class that
// arrives through an import, a parameter or a property of another object is
// outside it; callers document that boundary instead of guessing.
import ts from "typescript";

/** The Leaflet classes that answer the geometry-family question. */
const GEOMETRY_CLASSES: ReadonlySet<string> = new Set([
  "Marker",
  "CircleMarker",
  "Circle",
  "Polyline",
  "Polygon",
  "Rectangle",
]);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["window", "globalThis", "self"]);

/** Drop wrappers that do not change the referenced value. */
const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

const isGlobalObject = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  return ts.isIdentifier(inner) && GLOBAL_OBJECTS.has(inner.text);
};

/** `L`, `window.L`, `globalThis.L` or `self.L`. */
const isLeafletNamespace = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text === "L";
  return (
    ts.isPropertyAccessExpression(inner) &&
    inner.name.text === "L" &&
    isGlobalObject(inner.expression)
  );
};

const memberName = (node: ts.MemberName): string | null => {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  return null;
};

const propertyText = (node: ts.PropertyName | ts.BindingName): string | null => {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  // `{ ["Polygon"]: P } = L` names the same class through a computed key.
  if (ts.isComputedPropertyName(node)) {
    const inner = unwrap(node.expression);
    return ts.isStringLiteralLike(inner) ? inner.text : null;
  }
  return null;
};

/** The geometry class a direct reference names: `L.Marker`, `L["Marker"]`,
 *  `window.L.Marker`, ... or null. */
const leafletClassOf = (node: ts.Expression): string | null => {
  const inner = unwrap(node);
  if (ts.isPropertyAccessExpression(inner)) {
    const name = memberName(inner.name);
    return name !== null &&
      GEOMETRY_CLASSES.has(name) &&
      isLeafletNamespace(inner.expression)
      ? name
      : null;
  }
  if (ts.isElementAccessExpression(inner)) {
    const argument = unwrap(inner.argumentExpression);
    if (!ts.isStringLiteralLike(argument) || !GEOMETRY_CLASSES.has(argument.text)) {
      return null;
    }
    return isLeafletNamespace(inner.expression) ? argument.text : null;
  }
  return null;
};

type AliasGraph = {
  /** A binding initialised directly from a Leaflet geometry class. */
  readonly seeds: ReadonlyMap<string, string>;
  /** Where each seed was bound, for a readable hit. */
  readonly seedAt: ReadonlyMap<string, ts.Node>;
  /** `target` receives the class held by `source`. */
  readonly edges: ReadonlyArray<readonly [target: string, source: string]>;
  /** A named function returns the expression, so `fn()` can be a class. */
  readonly returns: ReadonlyArray<readonly [fn: string, value: ts.Expression]>;
};

const bindingName = (name: ts.BindingName): string | null =>
  ts.isIdentifier(name) ? name.text : null;

const collect = (sf: ts.SourceFile): AliasGraph => {
  const seeds = new Map<string, string>();
  const seedAt = new Map<string, ts.Node>();
  const edges: Array<readonly [string, string]> = [];
  const returns: Array<readonly [string, ts.Expression]> = [];

  const seedFrom = (name: string | null, value: ts.Expression): void => {
    if (name === null) return;
    const direct = leafletClassOf(value);
    if (direct !== null) {
      seeds.set(name, direct);
      seedAt.set(name, value);
      return;
    }
    const inner = unwrap(value);
    if (ts.isIdentifier(inner)) {
      edges.push([name, inner.text]);
    } else if (
      ts.isCallExpression(inner) &&
      ts.isIdentifier(unwrap(inner.expression))
    ) {
      edges.push([name, (unwrap(inner.expression) as ts.Identifier).text]);
    }
  };

  const addReturns = (fn: string | null, body: ts.Node): void => {
    if (fn === null) return;
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && node.expression) {
        returns.push([fn, node.expression]);
      }
      // A nested function owns its own returns.
      if (
        !ts.isFunctionDeclaration(node) &&
        !ts.isFunctionExpression(node) &&
        !ts.isArrowFunction(node) &&
        !ts.isMethodDeclaration(node)
      ) {
        ts.forEachChild(node, visit);
      }
    };
    visit(body);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name) && node.initializer) {
        seedFrom(node.name.text, node.initializer);
        if (
          ts.isArrowFunction(node.initializer) &&
          !ts.isBlock(node.initializer.body)
        ) {
          returns.push([node.name.text, node.initializer.body]);
        } else if (
          ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer)
        ) {
          addReturns(node.name.text, node.initializer.body);
        }
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        node.initializer &&
        isLeafletNamespace(node.initializer)
      ) {
        for (const element of node.name.elements) {
          const member = propertyText(element.propertyName ?? element.name);
          const local = bindingName(element.name);
          if (member !== null && local !== null && GEOMETRY_CLASSES.has(member)) {
            seeds.set(local, member);
            seedAt.set(local, element);
          }
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(unwrap(node.left))
    ) {
      seedFrom((unwrap(node.left) as ts.Identifier).text, node.right);
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      addReturns(node.name.text, node.body);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return { seeds, seedAt, edges, returns };
};

/** Every local name that can hold a Leaflet geometry class, fixed point. */
const taintedNames = (graph: AliasGraph): ReadonlyMap<string, string> => {
  const tainted = new Map(graph.seeds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [target, source] of graph.edges) {
      const held = tainted.get(source);
      if (held !== undefined && !tainted.has(target)) {
        tainted.set(target, held);
        changed = true;
      }
    }
    for (const [fn, value] of graph.returns) {
      if (tainted.has(fn)) continue;
      const direct = leafletClassOf(value);
      const inner = unwrap(value);
      const held =
        direct ?? (ts.isIdentifier(inner) ? tainted.get(inner.text) : undefined);
      if (held !== undefined) {
        tainted.set(fn, held);
        changed = true;
      }
    }
  }
  return tainted;
};

/** Every second-answer use in one source: a direct `instanceof L.<Class>`, a
 *  direct alias binding, or `instanceof`/`new` on a name the alias closure
 *  proves holds one. One string per hit, for readable RED failures. */
const classificationHits = (file: string, src: string): string[] => {
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const graph = collect(sf);
  const tainted = taintedNames(graph);
  const hits: string[] = [];
  const at = (node: ts.Node): string =>
    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

  for (const [name, klass] of graph.seeds) {
    hits.push(`${at(graph.seedAt.get(name)!)}: alias ${name} = L.${klass}`);
  }

  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    ) {
      const right = unwrap(node.right);
      const direct = leafletClassOf(right);
      if (direct !== null) {
        hits.push(`${at(node)}: instanceof L.${direct}`);
      } else if (ts.isIdentifier(right) && tainted.has(right.text)) {
        hits.push(
          `${at(node)}: instanceof ${right.text} (alias of ${tainted.get(right.text)})`,
        );
      }
    } else if (ts.isNewExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isIdentifier(callee) && tainted.has(callee.text)) {
        hits.push(
          `${at(node)}: new ${callee.text} (alias of ${tainted.get(callee.text)})`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

export { GEOMETRY_CLASSES, classificationHits, leafletClassOf };
