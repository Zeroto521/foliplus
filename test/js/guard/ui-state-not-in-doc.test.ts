// test/js/guard/ui-state-not-in-doc — hover/cursor/open UI state never enters the persisted layer doc.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createRailInteractionState } from "#control/LayerControl/ui/listPanel/railState.js";

const ROOT = resolve(process.cwd(), "foliplus/js/control/LayerControl");
const recordSrc = readFileSync(resolve(ROOT, "type.ts"), "utf-8");
const persistenceSrc = readFileSync(resolve(ROOT, "persistence.ts"), "utf-8");

const forbidden =
  /(hover|cursor|focus|drag|drop|openpanel|opensurface|surface|registry)/i;
const whitelist = ["version", "foldedRoles", "foldedFolders", "renamedNames", "layers"];

/** Names of the properties declared on one interface/type alias (AST, not prose). */
const memberNames = (node: ts.TypeLiteralNode | ts.InterfaceDeclaration): string[] => {
  const file = node.getSourceFile();
  return node.members
    .filter(ts.isPropertySignature)
    .map(member => member.name?.getText(file) ?? "")
    .filter(Boolean);
};

const interfaceFields = (src: string, name: string): string[] => {
  const file = ts.createSourceFile("type.ts", src, ts.ScriptTarget.Latest, true);
  const fields: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) {
      const literal = node.type;
      if (ts.isTypeLiteralNode(literal)) {
        for (const member of memberNames(literal)) fields.push(member);
      }
    }
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of memberNames(node)) fields.push(member);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return fields;
};

/** Keys literally written by `emptyRecord()` in persistence.ts. */
const emptyRecordKeys = (): string[] => {
  const file = ts.createSourceFile(
    "persistence.ts",
    persistenceSrc,
    ts.ScriptTarget.Latest,
    true,
  );
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "emptyRecord" &&
      node.initializer &&
      ts.isArrowFunction(node.initializer) &&
      node.initializer.body
    ) {
      const body = node.initializer.body;
      const object = ts.isParenthesizedExpression(body) ? body.expression : body;
      if (!ts.isObjectLiteralExpression(object)) {
        ts.forEachChild(node, visit);
        return;
      }
      for (const prop of object.properties) {
        if (ts.isPropertyAssignment(prop)) names.push(prop.name.getText(file));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
};

describe("UI state is not persisted", () => {
  it("the persisted record declares only intent dimensions", () => {
    const fields = interfaceFields(recordSrc, "LayerPersistedRecord");
    expect(fields.sort()).toEqual([...whitelist].sort());
    expect(fields.filter(field => forbidden.test(field))).toEqual([]);
  });

  it("emptyRecord writes the same whitelist, no UI-local key", () => {
    const keys = emptyRecordKeys().sort();
    expect(keys).toEqual([...whitelist].sort());
    expect(keys.filter(key => forbidden.test(key))).toEqual([]);
  });

  it("hover/cursor/open state exists only in the UI-local interaction state", () => {
    const uiKeys = Object.keys(createRailInteractionState([]));
    expect(uiKeys.filter(key => forbidden.test(key)).length).toBeGreaterThan(3);
    const persisted = new Set(interfaceFields(recordSrc, "LayerPersistedRecord"));
    expect(uiKeys.filter(key => persisted.has(key))).toEqual([]);
  });
});
