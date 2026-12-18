// test/js/guard/shared/layerTypeGraph - follows one declared type through the AST type graph.
//
// Used by privilegedFace.ts: a LayerAPI read slot is checked by walking its type
// through interfaces, aliases, imports, arrays, unions, optionals and generic
// arguments. The graph is parsed from TypeScript AST, never from a text regex, so
// a nested alias (`type Carrier = { nested: L.Layer }`) cannot hide.
import { posix } from "node:path";
import ts from "typescript";

/** Reads a repo-relative source file, or returns null when it does not exist.
 *  Injected so fixtures build a graph from an in-memory map. */
type SourceReader = (file: string) => string | null;

interface CheckContext {
  readonly read: SourceReader;
  readonly cache: Map<string, ts.SourceFile>;
  readonly seen: Set<string>;
}

/** Tier aliases to their source directory. A non-relative, unmapped specifier
 *  fails closed (reported as an unresolved type). */
const ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["#core/", "foliplus/js/core/"],
  ["#control/", "foliplus/js/control/"],
  ["#platform/", "foliplus/js/platform/"],
  ["#ui/", "foliplus/js/ui/"],
  ["#style/", "foliplus/js/style/"],
  ["#foliplus/", "foliplus/js/"],
];

/** Generic wrappers whose arguments still get checked. */
const DATA_WRAPPERS = new Set([
  "Array",
  "Exclude",
  "Extract",
  "Map",
  "NonNullable",
  "Omit",
  "Partial",
  "Pick",
  "Readonly",
  "ReadonlyArray",
  "Record",
  "Set",
]);

/** Names that are never pure data, whatever module they come from. */
const FORBIDDEN_NAMES = new Set(["Element", "Node", "Canvas"]);

const parse = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const sourceOf = (file: string, ctx: CheckContext): ts.SourceFile | null => {
  const cached = ctx.cache.get(file);
  if (cached) return cached;
  const text = ctx.read(file);
  if (text === null) return null;
  const sf = parse(file, text);
  ctx.cache.set(file, sf);
  return sf;
};

const declarationOf = (
  sf: ts.SourceFile,
  name: string,
): ts.InterfaceDeclaration | ts.TypeAliasDeclaration | null => {
  for (const statement of sf.statements) {
    if (
      (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
      statement.name.text === name
    ) {
      return statement;
    }
  }
  return null;
};

/** The module specifier and imported name one local binding came from. */
const importBindingOf = (
  sf: ts.SourceFile,
  local: string,
): { specifier: string; imported: string } | null => {
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== local) continue;
      return { specifier, imported: element.propertyName?.text ?? element.name.text };
    }
  }
  return null;
};

/** A re-export (`export type { X } from "./y.js"`) is an import with the
 *  opposite direction; the type graph must follow it or a barrel type is
 *  reported as unresolved. */
const reexportBindingOf = (
  sf: ts.SourceFile,
  local: string,
): { specifier: string; imported: string } | null => {
  for (const statement of sf.statements) {
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier === undefined) {
      continue;
    }
    if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
    const specifier = (statement.moduleSpecifier as ts.StringLiteral).text;
    for (const element of statement.exportClause.elements) {
      if (element.name.text !== local) continue;
      return { specifier, imported: element.propertyName?.text ?? element.name.text };
    }
  }
  return null;
};

const valueDeclarationOf = (
  sf: ts.SourceFile,
  name: string,
): ts.VariableDeclaration | null => {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        return declaration;
      }
    }
  }
  return null;
};

/** Candidate source files for one module specifier, in resolution order. */
const candidatesOf = (fromFile: string, specifier: string): string[] => {
  const dropped = specifier.replace(/\.js$/, "");
  const bases: string[] = [];
  if (dropped.startsWith(".")) {
    bases.push(posix.normalize(posix.join(posix.dirname(fromFile), dropped)));
  } else {
    for (const [alias, target] of ALIASES) {
      if (dropped.startsWith(alias)) {
        bases.push(`${target}${dropped.slice(alias.length)}`);
        break;
      }
    }
  }
  return bases.flatMap(base => [`${base}.ts`, `${base}/index.ts`]);
};

const resolveModule = (
  fromFile: string,
  specifier: string,
  ctx: CheckContext,
): string | null => {
  for (const candidate of candidatesOf(fromFile, specifier)) {
    if (sourceOf(candidate, ctx) !== null) return candidate;
  }
  return null;
};

/** Follow a type name to its declaration, crossing imports. A name already on
 *  the path (a recursive data type) is not expanded again. */
const resolveName = (
  file: string,
  sf: ts.SourceFile,
  name: string,
  ctx: CheckContext,
): {
  file: string;
  sf: ts.SourceFile;
  node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
} | null => {
  const local = declarationOf(sf, name);
  if (local) return { file, sf, node: local };
  const binding = importBindingOf(sf, name) ?? reexportBindingOf(sf, name);
  if (!binding) return null;
  const target = resolveModule(file, binding.specifier, ctx);
  if (target === null) return null;
  const targetSf = sourceOf(target, ctx);
  return targetSf === null
    ? null
    : resolveName(target, targetSf, binding.imported, ctx);
};

const qualifiedRoot = (name: ts.EntityName): string =>
  ts.isQualifiedName(name) ? qualifiedRoot(name.left) : name.text;

const expressionRoot = (expression: ts.Expression): string => {
  let current: ts.Expression = expression;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : "";
};

const isDomName = (name: string): boolean =>
  /^HTML/.test(name) ||
  FORBIDDEN_NAMES.has(name) ||
  name === "CanvasRenderingContext2D";

const signatureViolations = (
  parameters: ts.NodeArray<ts.ParameterDeclaration>,
  returnType: ts.TypeNode | undefined,
  file: string,
  ctx: CheckContext,
  path: string,
): string[] => [
  ...parameters.flatMap(param => typeViolations(param.type, file, ctx, path, "param")),
  ...typeViolations(returnType, file, ctx, path, "strict"),
];

/** Check one resolved declaration's members or alias body. Shared by the
 *  TypeReference branch and `namedTypeViolations`, so the rules have one
 *  implementation. */
const declarationViolations = (
  resolved: {
    file: string;
    node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
  },
  args: readonly ts.TypeNode[],
  ctx: CheckContext,
  path: string,
): string[] => {
  if (resolved.node.typeParameters) {
    // Generic alias: the declaration's parameters stand for the caller's
    // arguments, so only the arguments are checked here.
    return args.flatMap(arg => typeViolations(arg, resolved.file, ctx, path));
  }
  if (ts.isInterfaceDeclaration(resolved.node)) {
    return resolved.node.members.flatMap(member => {
      if (ts.isPropertySignature(member)) {
        const field = member.name?.getText() ?? "<member>";
        return typeViolations(member.type, resolved.file, ctx, `${path}.${field}`);
      }
      if (ts.isMethodSignature(member)) {
        return signatureViolations(
          member.parameters,
          member.type,
          resolved.file,
          ctx,
          path,
        );
      }
      if (ts.isIndexSignatureDeclaration(member)) {
        return typeViolations(member.type, resolved.file, ctx, path);
      }
      return [];
    });
  }
  return typeViolations(resolved.node.type, resolved.file, ctx, path);
};

/** Check one type expression in the pure-data closure.
 *
 *  `mode` is `slot` for a LayerAPI member's own type, `param` for a parameter of
 *  that member (a callback is legal there, but its own signature is still
 *  checked) and `strict` everywhere else, where a function type is a violation. */
const typeViolations = (
  node: ts.TypeNode | undefined,
  file: string,
  ctx: CheckContext,
  path: string,
  mode: "slot" | "param" | "strict" = "strict",
): string[] => {
  if (node === undefined) return [];
  const hit = (what: string): string[] => [`${path}: ${what}`];
  const keyword = node.kind;
  if (
    keyword === ts.SyntaxKind.StringKeyword ||
    keyword === ts.SyntaxKind.NumberKeyword ||
    keyword === ts.SyntaxKind.BooleanKeyword ||
    keyword === ts.SyntaxKind.VoidKeyword ||
    keyword === ts.SyntaxKind.UndefinedKeyword ||
    keyword === ts.SyntaxKind.NullKeyword ||
    keyword === ts.SyntaxKind.NeverKeyword ||
    keyword === ts.SyntaxKind.UnknownKeyword ||
    ts.isLiteralTypeNode(node)
  ) {
    return [];
  }
  if (keyword === ts.SyntaxKind.AnyKeyword) return hit("any is not a pure-data answer");
  if (ts.isArrayTypeNode(node)) {
    return typeViolations(node.elementType, file, ctx, path);
  }
  if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
    return node.types.flatMap(t => typeViolations(t, file, ctx, path, mode));
  }
  if (ts.isTypeOperatorNode(node)) {
    // `readonly` keeps the answer data; `keyof` is a string key set.
    return node.operator === ts.SyntaxKind.KeyOfKeyword
      ? []
      : typeViolations(node.type, file, ctx, path, mode);
  }
  if (ts.isParenthesizedTypeNode(node)) {
    return typeViolations(node.type, file, ctx, path, mode);
  }
  if (ts.isIndexedAccessTypeNode(node)) {
    return [
      ...typeViolations(node.objectType, file, ctx, path, mode),
      ...typeViolations(node.indexType, file, ctx, path, mode),
    ];
  }
  if (ts.isTypeLiteralNode(node)) {
    return node.members.flatMap(member => {
      if (ts.isPropertySignature(member)) {
        const name = member.name?.getText() ?? "<member>";
        return typeViolations(member.type, file, ctx, `${path}.${name}`);
      }
      if (ts.isMethodSignature(member)) {
        return signatureViolations(member.parameters, member.type, file, ctx, path);
      }
      if (ts.isIndexSignatureDeclaration(member)) {
        return typeViolations(member.type, file, ctx, path);
      }
      return [];
    });
  }
  if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) {
    return mode === "strict"
      ? hit("function type")
      : signatureViolations(node.parameters, node.type, file, ctx, path);
  }
  if (ts.isTypeQueryNode(node)) return valueViolations(node.exprName, file, ctx, path);
  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    if (qualifiedRoot(node.typeName) === "L") return hit(`Leaflet type ${name}`);
    if (name === "LayerRecord") return hit(`registry record ${name}`);
    if (isDomName(name)) return hit(`DOM type ${name}`);
    const args = node.typeArguments ?? [];
    if (DATA_WRAPPERS.has(name)) {
      return args.flatMap(arg => typeViolations(arg, file, ctx, path));
    }
    const key = `${file}#${name}#${mode}`;
    // A repeated or recursive type was already checked on this run (its
    // violations would have been reported then); only cycles and repeats
    // terminate here.
    if (ctx.seen.has(key)) return [];
    ctx.seen.add(key);
    const sf = sourceOf(file, ctx);
    if (sf === null) return hit(`unreadable source ${file}`);
    const resolved = resolveName(file, sf, name, ctx);
    if (resolved === null) return hit(`unresolved type ${name}`);
    return declarationViolations(resolved, args, ctx, path);
  }
  if (ts.isConditionalTypeNode(node)) {
    return [
      ...typeViolations(node.checkType, file, ctx, path, mode),
      ...typeViolations(node.extendsType, file, ctx, path, mode),
      ...typeViolations(node.trueType, file, ctx, path, mode),
      ...typeViolations(node.falseType, file, ctx, path, mode),
    ];
  }
  if (ts.isMappedTypeNode(node)) {
    return [
      ...typeViolations(node.typeParameter.constraint, file, ctx, path, mode),
      ...typeViolations(node.type, file, ctx, path, mode),
    ];
  }
  if (ts.isTemplateLiteralTypeNode(node)) {
    return node.templateSpans.flatMap(span =>
      typeViolations(span.type, file, ctx, path, mode),
    );
  }
  return [];
};

/** Check one named declaration's whole type closure with a fresh context.
 *  A fresh `seen` per root keeps a type visited under one root or mode from
 *  hiding a violation under another. */
const namedTypeViolations = (
  file: string,
  name: string,
  read: SourceReader,
  path: string = name,
): string[] => {
  const ctx: CheckContext = { read, cache: new Map(), seen: new Set() };
  const sf = sourceOf(file, ctx);
  if (sf === null) return [`${path}: unreadable source ${file}`];
  const resolved = resolveName(file, sf, name, ctx);
  if (resolved === null) return [`${path}: unresolved type ${name}`];
  ctx.seen.add(`${file}#${name}#strict`);
  return declarationViolations(resolved, [], ctx, path);
};

/** The value half of `typeof X`: a capability table is data only when every
 *  leaf is a literal, an array, an object, a freeze/number call, or another
 *  resolvable const. Anything opaque is reported rather than assumed pure. */
const valueViolations = (
  node: ts.Expression | ts.EntityName,
  file: string,
  ctx: CheckContext,
  path: string,
): string[] => {
  const sf = sourceOf(file, ctx);
  if (sf === null) return [`${path}: unreadable source ${file}`];
  let expr: ts.Expression | ts.EntityName = node;
  if (ts.isQualifiedName(expr)) {
    return qualifiedRoot(expr) === "L"
      ? [`${path}: Leaflet value ${expr.getText()}`]
      : [];
  }
  while (
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isParenthesizedExpression(expr)
  ) {
    expr = expr.expression;
  }
  if (ts.isIdentifier(expr)) {
    const local = valueDeclarationOf(sf, expr.text);
    if (local?.initializer) return valueViolations(local.initializer, file, ctx, path);
    const binding = importBindingOf(sf, expr.text);
    const target = binding ? resolveModule(file, binding.specifier, ctx) : null;
    const targetSf = target === null ? null : sourceOf(target, ctx);
    const imported =
      targetSf === null ? null : valueDeclarationOf(targetSf, binding!.imported);
    if (target !== null && imported?.initializer) {
      return valueViolations(imported.initializer, target, ctx, path);
    }
    return [`${path}: unresolved value ${expr.text}`];
  }
  if (
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isNumericLiteral(expr)
  ) {
    return [];
  }
  if (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return [];
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.flatMap(prop => {
      if (ts.isPropertyAssignment(prop)) {
        return valueViolations(
          prop.initializer,
          file,
          ctx,
          `${path}.${prop.name.getText()}`,
        );
      }
      if (ts.isSpreadAssignment(prop)) {
        return valueViolations(prop.expression, file, ctx, path);
      }
      if (ts.isShorthandPropertyAssignment(prop)) {
        return valueViolations(prop.name, file, ctx, `${path}.${prop.name.text}`);
      }
      return [`${path}: function member is not data`];
    });
  }
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.flatMap((element, index) =>
      ts.isSpreadElement(element)
        ? valueViolations(element.expression, file, ctx, path)
        : valueViolations(element, file, ctx, `${path}[${index}]`),
    );
  }
  if (ts.isCallExpression(expr)) {
    // Object.freeze / Number(...) / Object.values: a data transform; only its
    // arguments can carry a runtime object.
    return expr.arguments.flatMap((arg, index) =>
      valueViolations(arg, file, ctx, `${path}(${index})`),
    );
  }
  if (ts.isPrefixUnaryExpression(expr)) {
    return valueViolations(expr.operand, file, ctx, path);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return expressionRoot(expr) === "L"
      ? [`${path}: Leaflet value ${expr.getText()}`]
      : [];
  }
  return [`${path}: opaque value ${expr.getText()}`];
};

export {
  namedTypeViolations,
  parse,
  signatureViolations,
  sourceOf,
  typeViolations,
  valueViolations,
};
export type { CheckContext, SourceReader };
