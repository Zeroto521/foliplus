// test/js/guard/ui-state-not-in-doc — transient UI-local state never enters
// either persisted record; the two UI intents the design allows to persist
// (fold opinions, the panel's open/closed intent) are pinned by a whitelist.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createRailInteractionState } from "#control/LayerControl/ui/listPanel/railState.js";

const ROOT = resolve(process.cwd(), "foliplus/js/control/LayerControl");
const recordSrc = readFileSync(resolve(ROOT, "type.ts"), "utf-8");
const persistenceSrc = readFileSync(resolve(ROOT, "persistence.ts"), "utf-8");
const controlSrc = readFileSync(resolve(ROOT, "controlState.ts"), "utf-8");

const forbidden =
  /(hover|cursor|focus|drag|drop|openpanel|opensurface|surface|registry)/i;
const layerWhitelist = ["renamedNames", "layers"];
// Persisted UI intent only: the fold opinions and the panel's open/closed
// boolean. Everything transient (hover, cursor, focus, drag, surface) stays in
// memory and is rejected by the forbidden scan below.
const controlWhitelist = ["foldedRoles", "foldedFolders", "panelOpen"];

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

/** Keys literally written by an empty-record factory in the named source. */
const emptyRecordKeys = (src: string, fileName: string, name: string): string[] => {
  const file = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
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
  it("the layer record declares only intent dimensions", () => {
    const fields = interfaceFields(recordSrc, "LayerPersistedRecord");
    expect(fields.sort()).toEqual([...layerWhitelist].sort());
    expect(fields.filter(field => forbidden.test(field))).toEqual([]);
  });

  it("the control record declares only persisted UI intent", () => {
    const fields = interfaceFields(recordSrc, "ControlStateRecord");
    expect(fields.sort()).toEqual([...controlWhitelist].sort());
    expect(fields.filter(field => forbidden.test(field))).toEqual([]);
  });

  it("both empty-record factories write only their own whitelist", () => {
    const layer = emptyRecordKeys(
      persistenceSrc,
      "persistence.ts",
      "emptyRecord",
    ).sort();
    expect(layer).toEqual([...layerWhitelist].sort());
    expect(layer.filter(key => forbidden.test(key))).toEqual([]);
    const control = emptyRecordKeys(
      controlSrc,
      "controlState.ts",
      "emptyControlStateRecord",
    ).sort();
    // panelOpen is an optional opinion: an empty record means "the user never
    // said", so the panel can fall back to the author default. Every other
    // whitelisted intent must be written eagerly.
    expect(control).toEqual(
      controlWhitelist.filter(key => key !== "panelOpen").sort(),
    );
    expect(control.filter(key => forbidden.test(key))).toEqual([]);
    expect(layer.filter(key => controlWhitelist.includes(key))).toEqual([]);
  });

  it("hover/cursor/open state exists only in the UI-local interaction state", () => {
    const uiKeys = Object.keys(createRailInteractionState([]));
    expect(uiKeys.filter(key => forbidden.test(key)).length).toBeGreaterThan(3);
    const persisted = new Set([
      ...interfaceFields(recordSrc, "LayerPersistedRecord"),
      ...interfaceFields(recordSrc, "ControlStateRecord"),
    ]);
    expect(uiKeys.filter(key => persisted.has(key))).toEqual([]);
  });

  it("rejects a synthetic UI-local key in either record (RED proof)", () => {
    const layer = interfaceFields(
      "type LayerPersistedRecord = { version: number; hoveredRowKey: string | null };",
      "LayerPersistedRecord",
    );
    const control = interfaceFields(
      "type ControlStateRecord = { version: number; cursorRowKey: string | null };",
      "ControlStateRecord",
    );
    expect(layer.filter(field => forbidden.test(field))).toEqual(["hoveredRowKey"]);
    expect(control.filter(field => forbidden.test(field))).toEqual(["cursorRowKey"]);
    const empty = emptyRecordKeys(
      "const emptyRecord = () => ({ version: 1, openSurfaceId: null });",
      "synthetic.ts",
      "emptyRecord",
    );
    expect(empty.filter(key => forbidden.test(key))).toEqual(["openSurfaceId"]);
  });
});
