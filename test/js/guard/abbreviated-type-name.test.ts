// test/js/guard/abbreviated-type-name.test.ts — the abbreviation decision's
// type-name and exported-field rules.
//
// Rule A: a PascalCase type, interface, class or enum name may not end in the
// abbreviated suffixes Opts or Ctx (the full spellings are Options/Context).
// The *Fn convention for function-type aliases is deliberately exempt and not
// policed.
//
// Rule B: an exported production declaration (interface, type alias, class)
// may not carry a field named opts, ctx, mgr, el or fn unless the exact
// (name, file) pair is a reviewed exception. The exception table is exact,
// non-empty, stale-checked and reason-gated; a live violation that is not
// allowlisted is RED. The three exceptions are the non-null manager accessors
// named mgr by the framework convention (ControlInstance.mgr, MeasureMode.mgr
// and HeatmapControlUI.mgr), each paired with its nullable manager backing
// slot (mgr is the deliberate short name for the hot non-null handle;
// parameters also use mgr). The exported Canvas context fields are spelled
// context (CanvasHandle.context, RenderContext.context), so no ctx entry
// remains.
//
// Scope: Rule A (type names) scans foliplus/js production sources plus
// test/js TypeScript sources; Rule B (exported fields) scans production
// sources only. Object-literal methods (dom.el) and private class fields
// (LabelCanvas.ctx) are not exported fields and are out of scope by design.
import { sourceFile } from "./kit/ast.js";
import { productionSources, walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

const ABBREVIATED_TYPE_SUFFIXES = ["Opts", "Ctx"] as const;
const ABBREVIATED_FIELD_NAMES: ReadonlySet<string> = new Set([
  "opts",
  "ctx",
  "mgr",
  "el",
  "fn",
]);

type TypeNameViolation = {
  readonly file: string;
  readonly line: number;
  readonly name: string;
  readonly kind: string;
};

type FieldViolation = {
  readonly file: string;
  readonly line: number;
  readonly name: string;
  readonly owner: string;
  readonly kind: string;
};

type FieldAllowlistEntry = {
  readonly name: string;
  readonly file: string;
  readonly reason: string;
};

/** Reviewed exceptions: the three non-null manager accessors named mgr by the
 *  framework convention, each paired with its nullable manager backing slot.
 *  An exact (name, file) pair, a reason of at least 20 characters and a stale
 *  check keep the table honest; every entry is a field the abbreviation
 *  decision explicitly keeps. */
const FIELD_ALLOWLIST: readonly FieldAllowlistEntry[] = [
  {
    name: "mgr",
    file: "foliplus/js/core/lifecycle/defineControl.ts",
    reason:
      "Non-null manager accessor named mgr by the framework convention, paired with the nullable manager backing slot (mgr is the deliberate short name for the hot non-null handle; parameters also use mgr)",
  },
  {
    name: "mgr",
    file: "foliplus/js/control/MeasureControl/mode/base.ts",
    reason:
      "Non-null manager accessor named mgr by the framework convention, paired with the nullable manager backing slot (mgr is the deliberate short name for the hot non-null handle; parameters also use mgr)",
  },
  {
    name: "mgr",
    file: "foliplus/js/control/HeatmapControl/ui/type.ts",
    reason:
      "Non-null manager accessor named mgr by the framework convention, paired with the nullable manager backing slot (mgr is the deliberate short name for the hot non-null handle; parameters also use mgr)",
  },
];

const lineOf = (sf: ts.SourceFile, node: ts.Node): number =>
  sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node)?.some(modifier => modifier.kind === kind) ?? false);

const isExportedByList = (
  exportNames: ReadonlySet<string>,
  name: ts.Identifier | undefined,
): boolean => name !== undefined && exportNames.has(name.text);

/** Rule A: *Opts/*Ctx PascalCase type declarations. */
const typeNameViolations = (file: string, source: string): TypeNameViolation[] => {
  const sf = sourceFile(file, source);
  const violations: TypeNameViolation[] = [];
  const visit = (node: ts.Node): void => {
    let declaration:
      | ts.InterfaceDeclaration
      | ts.TypeAliasDeclaration
      | ts.ClassDeclaration
      | ts.EnumDeclaration
      | null = null;
    let kind: string | null = null;
    if (ts.isInterfaceDeclaration(node)) {
      declaration = node;
      kind = "interface";
    } else if (ts.isTypeAliasDeclaration(node)) {
      declaration = node;
      kind = "type alias";
    } else if (ts.isClassDeclaration(node)) {
      declaration = node;
      kind = "class";
    } else if (ts.isEnumDeclaration(node)) {
      declaration = node;
      kind = "enum";
    }
    if (declaration !== null && declaration.name && kind !== null) {
      const name = declaration.name.text;
      if (ABBREVIATED_TYPE_SUFFIXES.some(suffix => name.endsWith(suffix))) {
        violations.push({ file, line: lineOf(sf, declaration), name, kind });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
};

/** Rule B: abbreviated fields on exported interfaces, type aliases and
 *  classes. Type aliases are resolved through local alias references so the
 *  union arms of `Command` and the conditional branches of `ControlInstance`
 *  are judged like a direct type literal. */
const exportedFieldViolations = (file: string, source: string): FieldViolation[] => {
  const sf = sourceFile(file, source);
  const aliases = new Map<string, ts.TypeNode>();
  const exportNames = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node)) aliases.set(node.name.text, node.type);
    if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        exportNames.add((element.propertyName ?? element.name).text);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const violations: FieldViolation[] = [];
  const seen = new Set<string>();
  const push = (node: ts.Node, name: string, owner: string, kind: string): void => {
    const line = lineOf(sf, node);
    const key = `${file}:${line}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ file, line, name, owner, kind });
  };

  const scanType = (
    type: ts.TypeNode | undefined,
    owner: string,
    resolving: ReadonlySet<string>,
  ): void => {
    if (!type) return;
    if (ts.isTypeLiteralNode(type)) {
      for (const member of type.members) {
        if (
          ts.isPropertySignature(member) &&
          ts.isIdentifier(member.name) &&
          ABBREVIATED_FIELD_NAMES.has(member.name.text)
        ) {
          push(member, member.name.text, owner, "property signature");
        }
        if (ts.isPropertySignature(member) && member.type) {
          scanType(member.type, owner, resolving);
        }
        if (ts.isMethodSignature(member)) {
          if (member.type) scanType(member.type, owner, resolving);
          for (const parameter of member.parameters) {
            scanType(parameter.type, owner, resolving);
          }
        }
      }
      return;
    }
    if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) {
      for (const part of type.types) scanType(part, owner, resolving);
      return;
    }
    if (ts.isParenthesizedTypeNode(type)) {
      scanType(type.type, owner, resolving);
      return;
    }
    if (ts.isConditionalTypeNode(type)) {
      scanType(type.trueType, owner, resolving);
      scanType(type.falseType, owner, resolving);
      return;
    }
    if (ts.isTupleTypeNode(type)) {
      for (const element of type.elements) scanType(element, owner, resolving);
      return;
    }
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const target = aliases.get(type.typeName.text);
      if (target && !resolving.has(type.typeName.text)) {
        scanType(target, owner, new Set([...resolving, type.typeName.text]));
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isInterfaceDeclaration(node) &&
      (hasModifier(node, ts.SyntaxKind.ExportKeyword) ||
        isExportedByList(exportNames, node.name))
    ) {
      for (const member of node.members) {
        if (
          ts.isPropertySignature(member) &&
          ts.isIdentifier(member.name) &&
          ABBREVIATED_FIELD_NAMES.has(member.name.text)
        ) {
          push(member, member.name.text, node.name.text, "property signature");
        }
      }
    }
    if (
      ts.isTypeAliasDeclaration(node) &&
      (hasModifier(node, ts.SyntaxKind.ExportKeyword) ||
        isExportedByList(exportNames, node.name))
    ) {
      scanType(node.type, node.name.text, new Set([node.name.text]));
    }
    if (
      ts.isClassDeclaration(node) &&
      node.name &&
      (hasModifier(node, ts.SyntaxKind.ExportKeyword) ||
        isExportedByList(exportNames, node.name))
    ) {
      for (const member of node.members) {
        if (
          ts.isPropertyDeclaration(member) &&
          ts.isIdentifier(member.name) &&
          ABBREVIATED_FIELD_NAMES.has(member.name.text) &&
          !hasModifier(member, ts.SyntaxKind.PrivateKeyword)
        ) {
          push(member, member.name.text, node.name.text, "class field");
        }
        if (
          ts.isGetAccessorDeclaration(member) &&
          ts.isIdentifier(member.name) &&
          ABBREVIATED_FIELD_NAMES.has(member.name.text) &&
          !hasModifier(member, ts.SyntaxKind.PrivateKeyword)
        ) {
          push(member, member.name.text, node.name.text, "getter");
        }
        if (ts.isConstructorDeclaration(member)) {
          for (const parameter of member.parameters) {
            if (
              ts.isParameterPropertyDeclaration(parameter, parameter.parent) &&
              ts.isIdentifier(parameter.name) &&
              ABBREVIATED_FIELD_NAMES.has(parameter.name.text) &&
              !hasModifier(parameter, ts.SyntaxKind.PrivateKeyword)
            ) {
              push(parameter, parameter.name.text, node.name.text, "parameter");
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
};

const allowlistKey = (entry: {
  readonly name: string;
  readonly file: string;
}): string => `${entry.name}@${entry.file}`;

const allowlistProblems = (
  violations: readonly FieldViolation[],
  allowlist: readonly FieldAllowlistEntry[],
): string[] => {
  const problems: string[] = [];
  if (allowlist.length === 0) problems.push("field allowlist is empty");
  const liveKeys = new Set(violations.map(allowlistKey));
  const allowedKeys = new Set<string>();
  for (const entry of allowlist) {
    const key = allowlistKey(entry);
    if (allowedKeys.has(key)) problems.push(`${key}: duplicate allowlist entry`);
    allowedKeys.add(key);
    if (entry.reason.trim().length < 20) {
      problems.push(`${key}: allowlist reason is shorter than 20 characters`);
    }
    if (!liveKeys.has(key)) {
      problems.push(
        `${key}: allowlist entry is stale (no live abbreviated exported field)`,
      );
    }
  }
  for (const violation of violations) {
    const key = allowlistKey(violation);
    if (!allowedKeys.has(key)) {
      problems.push(
        `${violation.file}:${violation.line} ${violation.owner}.${violation.name}: abbreviated exported field is not allowlisted`,
      );
    }
  }
  return problems;
};

describe("abbreviated type names and the mgr accessor convention", () => {
  const production = productionSources(ROOT);
  const testSources = new Map<string, string>();
  for (const absolute of walkProductionTs(resolve(ROOT, "test/js"))) {
    testSources.set(
      relative(ROOT, absolute).replace(/\\/g, "/"),
      readFileSync(absolute, "utf8"),
    );
  }
  const scanned = [...production, ...testSources];
  const typeViolations = scanned.flatMap(([file, source]) =>
    typeNameViolations(file, source),
  );
  const fieldViolations = [...production].flatMap(([file, source]) =>
    exportedFieldViolations(file, source),
  );

  it("scans the real trees, not an empty walk", () => {
    expect(production.size).toBeGreaterThan(400);
    expect(testSources.size).toBeGreaterThan(100);
    expect(typeViolations).toEqual([]);
    expect(fieldViolations.length).toBeGreaterThan(0);
  });

  it("has no abbreviated *Opts or *Ctx type names", () => {
    expect(typeViolations).toEqual([]);
  });

  it("keeps every exported abbreviated field on the exact allowlist (mgr accessor convention)", () => {
    expect(FIELD_ALLOWLIST.length).toBeGreaterThan(0);
    expect(allowlistProblems(fieldViolations, FIELD_ALLOWLIST)).toEqual([]);
  });

  it("RED: a *Opts or *Ctx type name is reported", () => {
    expect(
      typeNameViolations("probe.ts", "interface ProbeOpts { value: string }"),
    ).toHaveLength(1);
    expect(
      typeNameViolations("probe.ts", "type ProbeCtx = { value: string };"),
    ).toHaveLength(1);
    expect(typeNameViolations("probe.ts", "class ProbeOpts {}")).toHaveLength(1);
    // *Fn is exempt, and the full spellings are fine.
    expect(
      typeNameViolations("probe.ts", "type CallbackFn = (value: string) => void;"),
    ).toEqual([]);
    expect(typeNameViolations("probe.ts", "type Options = { value: string };")).toEqual(
      [],
    );
  });

  it("RED: a non-allowlisted exported abbreviated field is reported", () => {
    const violations = exportedFieldViolations(
      "probe.ts",
      "export interface Probe { opts: { force: boolean } }",
    );
    expect(violations).toHaveLength(1);
    expect(allowlistProblems(violations, FIELD_ALLOWLIST)).not.toEqual([]);
    // A private class field and a non-exported declaration are out of scope.
    expect(
      exportedFieldViolations(
        "probe.ts",
        "class PrivateProbe { private opts = 1; } interface Hidden { opts: number }",
      ),
    ).toEqual([]);
  });

  it("RED: a stale, short-reason or duplicate allowlist entry is reported", () => {
    const entry = FIELD_ALLOWLIST[0]!;
    expect(allowlistProblems([], [entry])).toContain(
      `${entry.name}@${entry.file}: allowlist entry is stale (no live abbreviated exported field)`,
    );
    expect(allowlistProblems([], [{ ...entry, reason: "too short" }])).toContain(
      `${entry.name}@${entry.file}: allowlist reason is shorter than 20 characters`,
    );
    expect(allowlistProblems([], [entry, entry])).toContain(
      `${entry.name}@${entry.file}: duplicate allowlist entry`,
    );
  });
});
