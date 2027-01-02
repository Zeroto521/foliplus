// test/js/guard/kind-dictionary-drift — kind tables stay exact and their union
// discriminants stay derived from the table, never from a second literal copy.
//
// Three checks share one type-aware production scan:
//   1. the eight dictionaries added with the write-kind batch are pinned
//      key-by-key and value-by-value in their owning source file;
//   2. every multi-member object union whose discriminant has an existing
//      `as const` table with the same value set must derive that discriminant
//      from the table (`typeof TABLE.*`), not spell the words again — the
//      `ValueConfig.kind` drift shape;
//   3. every multi-member object union's main discriminant is named `kind`.
//      Secondary discriminants (for example EventOrigin.via) are allowed when
//      `kind` is also present; a table-row alias such as BorderField keeps its
//      data-column names because its columns are not tags.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

type KindTablePin = {
  readonly file: string;
  readonly name: string;
  readonly entries: Readonly<Record<string, string>>;
};

const NEW_KIND_TABLES: readonly KindTablePin[] = [
  {
    file: "foliplus/js/control/LayerControl/type.ts",
    name: "CONTENT_CHANGE_KIND",
    entries: { NONE: "none", SYNC: "sync", FRAME: "frame" },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/openSurface.ts",
    name: "SURFACE_KIND",
    entries: {
      ATTRS: "attrs",
      FILTER: "filter",
      MENU: "menu",
      RENAME: "rename",
      STYLE: "style",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/filter.ts",
    name: "FILTER_VIEW_KIND",
    entries: { EMPTY: "empty", ROWS: "rows" },
  },
  {
    file: "foliplus/js/core/event/producer.ts",
    name: "VALIDATION_KIND",
    entries: { OK: "ok", IGNORED: "ignored", MISUSE: "misuse" },
  },
  {
    file: "foliplus/js/platform/timer.ts",
    name: "TIMER_KIND",
    entries: { TIMEOUT: "timeout", INTERVAL: "interval", RAF: "raf" },
  },
  {
    file: "foliplus/js/core/layer/runtime/type.ts",
    name: "LAYER_MUTATION_KIND",
    entries: { INSERT: "insert", REPLACE_CONTENT: "replace-content" },
  },
  {
    file: "foliplus/js/core/layer/runtime/paneLedger.ts",
    name: "PANE_RELEASE_KIND",
    entries: { RELEASED: "released", NOT_OWNER: "not-owner", ABSENT: "absent" },
  },
  {
    file: "foliplus/js/core/layer/model/type.ts",
    name: "FILL_SCALE_KIND",
    entries: { CONTINUOUS: "continuous", STEPPED: "stepped" },
  },
];

type ConstTable = {
  readonly file: string;
  readonly name: string;
  readonly entries: readonly (readonly [string, string])[];
};

type ConstObject = {
  readonly object: ts.ObjectLiteralExpression;
  readonly hasAsConst: boolean;
};

/** Unwrap `{...} as const` and the `Object.freeze({...} as const)` shape used by
 *  the public command vocabulary. A freeze without an inner `as const` has
 *  widened values and is not a literal table. */
const unwrapConstObject = (
  expression: ts.Expression,
  sf: ts.SourceFile,
): ConstObject | null => {
  if (ts.isObjectLiteralExpression(expression)) {
    return { object: expression, hasAsConst: false };
  }
  if (ts.isAsExpression(expression)) {
    return ts.isObjectLiteralExpression(expression.expression)
      ? {
          object: expression.expression,
          hasAsConst: expression.type.getText(sf) === "const",
        }
      : null;
  }
  if (
    ts.isCallExpression(expression) &&
    expression.expression.getText(sf) === "Object.freeze" &&
    expression.arguments.length === 1
  ) {
    const argument = expression.arguments[0];
    if (argument !== undefined) return unwrapConstObject(argument, sf);
  }
  return null;
};

/** String-valued members of one object literal, or null when any member is
 *  not a plain string property (a non-string table is not a kind table). */
const stringEntriesOf = (
  object: ts.ObjectLiteralExpression,
): [string, string][] | null => {
  const entries: [string, string][] = [];
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) return null;
    const name =
      ts.isIdentifier(property.name) ||
      ts.isStringLiteral(property.name) ||
      ts.isNoSubstitutionTemplateLiteral(property.name)
        ? property.name.text
        : null;
    if (name === null) return null;
    const value =
      ts.isStringLiteral(property.initializer) ||
      ts.isNoSubstitutionTemplateLiteral(property.initializer)
        ? property.initializer.text
        : null;
    if (value === null) return null;
    entries.push([name, value]);
  }
  return entries.length > 0 ? entries : null;
};

/** Every top-level `const NAME = {...} as const` declaration in one source. */
const topLevelConstDeclarations = (sf: ts.SourceFile): ts.VariableDeclaration[] => {
  const declarations: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isVariableStatement(node.parent.parent) &&
      node.parent.parent.parent === sf
    ) {
      declarations.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return declarations;
};

/** Read one named table with exact pin diagnostics. */
const readConstTable = (
  rel: string,
  source: string,
  name: string,
): { table: ConstTable | null; problems: string[] } => {
  const sf = sourceFile(rel, source);
  const declarations = topLevelConstDeclarations(sf).filter(
    declaration => ts.isIdentifier(declaration.name) && declaration.name.text === name,
  );
  const problems: string[] = [];
  if (declarations.length === 0) {
    return { table: null, problems: [`${rel}: table ${name} not found`] };
  }
  if (declarations.length > 1) {
    problems.push(`${rel}: table ${name} declared ${declarations.length} times`);
  }
  const declaration = declarations[0]!;
  const initializer = declaration.initializer;
  const unwrapped =
    initializer === undefined ? null : unwrapConstObject(initializer, sf);
  if (unwrapped === null) {
    return {
      table: null,
      problems: [...problems, `${rel}: ${name} is not a string table`],
    };
  }
  if (!unwrapped.hasAsConst) {
    problems.push(`${rel}: ${name} is not an as const table`);
  }
  const entries = stringEntriesOf(unwrapped.object);
  if (entries === null) {
    return {
      table: null,
      problems: [...problems, `${rel}: ${name} has non-string members`],
    };
  }
  const keys = entries.map(([key]) => key);
  if (new Set(keys).size !== keys.length) {
    problems.push(`${rel}: ${name} repeats a member key`);
  }
  return { table: { file: rel, name, entries }, problems };
};

/** Every top-level string-valued `as const` table in one source. */
const collectStringTables = (rel: string, source: string): ConstTable[] => {
  const sf = sourceFile(rel, source);
  const tables: ConstTable[] = [];
  for (const declaration of topLevelConstDeclarations(sf)) {
    const initializer = declaration.initializer;
    if (initializer === undefined) continue;
    const unwrapped = unwrapConstObject(initializer, sf);
    if (unwrapped === null || !unwrapped.hasAsConst) continue;
    const entries = stringEntriesOf(unwrapped.object);
    if (entries === null) continue;
    const keys = entries.map(([key]) => key);
    if (new Set(keys).size !== keys.length) continue;
    const name = declaration.name.getText(sf);
    tables.push({ file: rel, name, entries });
  }
  return tables;
};

const tableValueSet = (table: ConstTable): string[] =>
  [...new Set(table.entries.map(([, value]) => value))].sort();

const sameValueSet = (left: readonly string[], right: readonly string[]): boolean => {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return (
    leftSet.size === rightSet.size && [...leftSet].every(value => rightSet.has(value))
  );
};

const isObjectType = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Object) !== 0;

/** Resolved string-literal values of a property type, with optionality's
 *  undefined removed. Null means the property is not a pure string-literal
 *  discriminant (for example a boolean, number or open string). */
const literalValues = (type: ts.Type): string[] | null => {
  const members = (type.isUnion() ? type.types : [type]).filter(
    member => (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) === 0,
  );
  if (members.length === 0) return null;
  const values: string[] = [];
  for (const member of members) {
    if ((member.flags & ts.TypeFlags.StringLiteral) === 0) return null;
    values.push((member as ts.StringLiteralType).value);
  }
  return [...new Set(values)].sort();
};

const isTableRowAlias = (node: ts.TypeAliasDeclaration): boolean => {
  let typeNode: ts.TypeNode = node.type;
  while (ts.isParenthesizedTypeNode(typeNode)) typeNode = typeNode.type;
  if (!ts.isIndexedAccessTypeNode(typeNode)) return false;
  let objectType: ts.TypeNode = typeNode.objectType;
  while (ts.isParenthesizedTypeNode(objectType)) objectType = objectType.type;
  return (
    ts.isTypeQueryNode(objectType) &&
    typeNode.indexType.kind === ts.SyntaxKind.NumberKeyword
  );
};

/** A bare string-literal type node (possibly a union of bare literals). A
 *  `typeof TABLE.X` query or an alias reference is derived, not bare. */
const hasBareStringLiteral = (typeNode: ts.TypeNode): boolean => {
  if (ts.isParenthesizedTypeNode(typeNode)) return hasBareStringLiteral(typeNode.type);
  if (ts.isLiteralTypeNode(typeNode)) return ts.isStringLiteral(typeNode.literal);
  if (ts.isUnionTypeNode(typeNode)) {
    return typeNode.types.some(hasBareStringLiteral);
  }
  return false;
};

const propertyHasBareStringLiteral = (member: ts.Type, name: string): boolean => {
  const property = member.getProperty(name);
  for (const declaration of property?.getDeclarations() ?? []) {
    if (
      (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)) &&
      declaration.type !== undefined &&
      hasBareStringLiteral(declaration.type)
    ) {
      return true;
    }
  }
  return false;
};

/** Values of a bare string-literal type node, or null when the node is a
 *  reference/query/mixed shape and therefore not a second literal copy. */
const bareStringValues = (typeNode: ts.TypeNode): string[] | null => {
  if (ts.isParenthesizedTypeNode(typeNode)) return bareStringValues(typeNode.type);
  if (ts.isLiteralTypeNode(typeNode) && ts.isStringLiteral(typeNode.literal)) {
    return [typeNode.literal.text];
  }
  if (!ts.isUnionTypeNode(typeNode)) return null;
  const values: string[] = [];
  for (const member of typeNode.types) {
    if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
      values.push(member.literal.text);
    } else if (
      ts.isLiteralTypeNode(member) &&
      member.literal.kind === ts.SyntaxKind.UndefinedKeyword
    ) {
      continue;
    } else {
      return null;
    }
  }
  return values.length > 0 ? [...new Set(values)].sort() : null;
};

type UnionScan = {
  readonly stringTables: number;
  readonly unionAliases: number;
  readonly tableRowAliases: number;
  readonly kindGroups: number;
  readonly discriminantViolations: readonly string[];
  readonly bareLiteralViolations: readonly string[];
};

const compilerOptionsFor = (root: string): ts.CompilerOptions => {
  const configPath = join(root, "tsconfig.json");
  if (!ts.sys.fileExists(configPath)) {
    return {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    };
  }
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  return parsed.options;
};

const scanRoot = (root: string): UnionScan => {
  const sources = productionSources(root);
  const stringTables: ConstTable[] = [];
  for (const [rel, source] of sources) {
    stringTables.push(...collectStringTables(rel, source));
  }
  const files = [...sources.keys()].map(rel => join(root, rel));
  const program = ts.createProgram(files, compilerOptionsFor(root));
  const checker = program.getTypeChecker();
  let unionAliases = 0;
  let tableRowAliases = 0;
  let kindGroups = 0;
  const discriminantViolations: string[] = [];
  const bareLiteralViolations: string[] = [];

  for (const rel of sources.keys()) {
    const sf = program.getSourceFile(join(root, rel));
    if (sf === undefined) continue;
    // config-schema.ts is emitted from the Python config-schema package; its
    // literal unions mirror the Python schema rather than a hand-maintained
    // TS table, so they are not the drift shape this guard owns.
    const isGenerated = (sources.get(rel) ?? "")
      .split("\n")
      .slice(0, 4)
      .some(line => line.includes("AUTO-GENERATED"));
    const lineOf = (node: ts.Node): number =>
      sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    const visitProperty = (node: ts.PropertySignature): void => {
      if (node.type === undefined) return;
      const name =
        ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)
          ? node.name.text
          : null;
      // The interface pass exists for the single-object `kind` shape (such as
      // FillAuthorScale); other property names are semantic columns and are
      // not discriminants.
      if (name !== "kind") return;
      const values = bareStringValues(node.type);
      if (values === null) return;
      const matching = stringTables.filter(table =>
        sameValueSet(tableValueSet(table), values),
      );
      if (matching.length === 0) return;
      bareLiteralViolations.push(
        `${rel}:${lineOf(node)} ${name} spells bare literals for ${matching
          .map(table => `${table.name} (${table.file})`)
          .join(", ")}`,
      );
    };

    const visit = (node: ts.Node): void => {
      if (ts.isPropertySignature(node) && !isGenerated) visitProperty(node);
      if (ts.isTypeAliasDeclaration(node)) {
        const type = checker.getTypeAtLocation(node);
        if (type.isUnion()) {
          const members = type.types.filter(isObjectType);
          if (members.length >= 2) {
            const names = new Set<string>();
            for (const member of members) {
              for (const property of member.getProperties()) {
                names.add(property.getName());
              }
            }
            const discriminants: { name: string; values: string[] }[] = [];
            for (const name of names) {
              const sets: string[][] = [];
              let isPureLiteral = true;
              for (const member of members) {
                const property = member.getProperty(name);
                if (property === undefined) {
                  isPureLiteral = false;
                  break;
                }
                const values = literalValues(
                  checker.getTypeOfSymbolAtLocation(property, node),
                );
                if (values === null) {
                  isPureLiteral = false;
                  break;
                }
                sets.push(values);
              }
              if (!isPureLiteral) continue;
              if (new Set(sets.map(values => values.join("|"))).size < 2) continue;
              discriminants.push({
                name,
                values: [...new Set(sets.flat())].sort(),
              });
            }
            if (discriminants.length > 0) {
              if (isTableRowAlias(node)) {
                tableRowAliases += 1;
              } else {
                unionAliases += 1;
                if (discriminants.some(item => item.name === "kind")) {
                  kindGroups += 1;
                } else {
                  discriminantViolations.push(
                    `${rel}:${lineOf(node)} ${node.name.text} has discriminant ${discriminants
                      .map(item => item.name)
                      .join(", ")} instead of kind`,
                  );
                }
                for (const discriminant of isGenerated ? [] : discriminants) {
                  const matching = stringTables.filter(table =>
                    sameValueSet(tableValueSet(table), discriminant.values),
                  );
                  if (matching.length === 0) continue;
                  if (
                    !members.some(member =>
                      propertyHasBareStringLiteral(member, discriminant.name),
                    )
                  ) {
                    continue;
                  }
                  bareLiteralViolations.push(
                    `${rel}:${lineOf(node)} ${node.name.text}.${discriminant.name} spells bare literals for ${matching
                      .map(table => `${table.name} (${table.file})`)
                      .join(", ")}`,
                  );
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  return {
    stringTables: stringTables.length,
    unionAliases,
    tableRowAliases,
    kindGroups,
    discriminantViolations,
    bareLiteralViolations,
  };
};

const scanSource = (files: Readonly<Record<string, string>>): UnionScan => {
  const root = mkdtempSync(join(tmpdir(), "kind-dictionary-drift-"));
  try {
    const dir = join(root, "foliplus", "js");
    mkdirSync(dir, { recursive: true });
    for (const [rel, source] of Object.entries(files)) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    return scanRoot(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

let productionScanCache: UnionScan | undefined;
const productionScan = (): UnionScan => {
  productionScanCache ??= scanRoot(ROOT);
  return productionScanCache;
};

describe("kind dictionary pins", () => {
  for (const pin of NEW_KIND_TABLES) {
    it(`pins ${pin.name} in ${pin.file}`, () => {
      const source = productionSources(ROOT).get(pin.file);
      expect(source, `${pin.file} is missing from the production tree`).toBeDefined();
      const read = readConstTable(pin.file, source!, pin.name);
      expect(read.problems).toEqual([]);
      expect(read.table?.entries).toEqual(Object.entries(pin.entries));
    });
  }

  it("turns RED when a table value drifts, a table disappears or loses as const", () => {
    const pin = NEW_KIND_TABLES[0]!;
    const source = productionSources(ROOT).get(pin.file)!;
    const drifted = source.replace('FRAME: "frame"', 'FRAME: "frames"');
    expect(drifted).not.toBe(source);
    const driftedRead = readConstTable(pin.file, drifted, pin.name);
    expect(driftedRead.problems).toEqual([]);
    expect(driftedRead.table?.entries).not.toEqual(Object.entries(pin.entries));

    const missing = readConstTable(pin.file, source, "MISSING_KIND");
    expect(missing.problems).toContainEqual(expect.stringContaining("not found"));

    const widened = source.replace(
      /const CONTENT_CHANGE_KIND = \{([\s\S]*?)\} as const;/,
      "const CONTENT_CHANGE_KIND = {$1};",
    );
    expect(widened).not.toBe(source);
    expect(readConstTable(pin.file, widened, pin.name).problems).toContainEqual(
      expect.stringContaining("not an as const table"),
    );
  });
});

describe("kind discriminant drift", () => {
  it("scans the production tree, not an empty walk", () => {
    const scan = productionScan();
    expect(scan.stringTables).toBeGreaterThan(20);
    expect(scan.unionAliases).toBeGreaterThan(20);
    expect(scan.kindGroups).toBe(26);
    expect(scan.tableRowAliases).toBeGreaterThan(0);
  }, 60_000);

  it("names every main discriminant kind", () => {
    expect(productionScan().discriminantViolations).toEqual([]);
  });

  it("keeps every union discriminant derived from its table", () => {
    expect(productionScan().bareLiteralViolations).toEqual([]);
  });

  it("turns RED on a non-kind main discriminant, including status and op", () => {
    const scan = scanSource({
      "probe.ts": [
        'type ByType = { type: "a"; value: number } | { type: "b"; label: string };',
        'type ByStatus = { status: "a" } | { status: "b" };',
        'type ByOp = { op: "a" } | { op: "b" };',
      ].join("\n"),
    });
    expect(scan.discriminantViolations).toHaveLength(3);
    expect(scan.discriminantViolations.join("\n")).toContain("ByType");
    expect(scan.discriminantViolations.join("\n")).toContain("ByStatus");
    expect(scan.discriminantViolations.join("\n")).toContain("ByOp");
  });

  it("allows a kind union with a secondary discriminant", () => {
    const scan = scanSource({
      "probe.ts": [
        'type Event = { kind: "a"; via?: "x" } | { kind: "b"; via?: "y" };',
      ].join("\n"),
    });
    expect(scan.discriminantViolations).toEqual([]);
  });

  it("skips a table-row alias whose columns are data, not tags", () => {
    const scan = scanSource({
      "probe.ts": [
        'const ROWS = [{ field: "color" }, { field: "weight" }] as const;',
        "type Row = (typeof ROWS)[number];",
      ].join("\n"),
    });
    expect(scan.tableRowAliases).toBe(1);
    expect(scan.discriminantViolations).toEqual([]);
  });

  it("turns RED on a bare union literal matching an as const table", () => {
    const scan = scanSource({
      "probe.ts": [
        'const KIND = { A: "a", B: "b" } as const;',
        'type Value = { kind: typeof KIND.A } | { kind: "b" };',
      ].join("\n"),
    });
    expect(scan.bareLiteralViolations).not.toEqual([]);
    expect(scan.bareLiteralViolations.join("\n")).toContain("KIND");
  });

  it("stays GREEN when both union arms derive from the table", () => {
    const scan = scanSource({
      "probe.ts": [
        'const KIND = { A: "a", B: "b" } as const;',
        "type Value = { kind: typeof KIND.A } | { kind: typeof KIND.B };",
      ].join("\n"),
    });
    expect(scan.bareLiteralViolations).toEqual([]);
  });

  it("turns RED on a bare interface kind union matching a table", () => {
    const scan = scanSource({
      "probe.ts": [
        'const KIND = { A: "a", B: "b" } as const;',
        'interface Shape { kind: "a" | "b"; }',
      ].join("\n"),
    });
    expect(scan.bareLiteralViolations).not.toEqual([]);
    expect(scan.bareLiteralViolations.join("\n")).toContain("KIND");
  });
});
