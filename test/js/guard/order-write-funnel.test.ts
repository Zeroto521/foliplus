// test/js/guard/order-write-funnel — order doc writes stay in the funnel, never a registry bypass.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus/js");
const DOC_FUNNELS = new Set(["init", "applyDoc", "applyCommand"]);
const REGISTRY_FUNNELS = new Set(["registerEntry"]);

// Known blind spots (accepted P3): this AST scan recognizes plain `=` writes
// and the three named registry reorder calls. It does not yet model `delete`,
// `Object.assign` or in-place `layers.splice`, so a future bypass using those
// shapes needs a guard update alongside the production change.

const isThis = (node: ts.Expression): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword;

const sourceFile = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const enclosing = (node: ts.Node, sf: ts.SourceFile): string => {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isConstructorDeclaration(cur)) return "constructor";
    if (
      ts.isMethodDeclaration(cur) ||
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur)
    ) {
      const name = cur.name?.getText(sf);
      if (name) return name;
    }
    cur = cur.parent;
  }
  return "<top-level>";
};

const isOrderDoc = (node: ts.Expression): boolean =>
  ts.isPropertyAccessExpression(node) &&
  isThis(node.expression) &&
  node.name.text === "orderDoc";

const isNodeWriteTarget = (node: ts.Expression): boolean =>
  ts.isElementAccessExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  isThis(node.expression.expression) &&
  node.expression.name.text === "orderDoc" &&
  node.expression.getText().endsWith(".orderDoc.nodes");

const violations = (files: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    const sf = sourceFile(file, src);
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const owner = enclosing(node, sf);
        if (isOrderDoc(node.left) && !DOC_FUNNELS.has(owner)) {
          out.push(`${file}:${owner} — direct order doc assignment`);
        } else if (isNodeWriteTarget(node.left) && !DOC_FUNNELS.has(owner)) {
          out.push(`${file}:${owner} — direct order node mutation`);
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const target = node.expression;
        if (
          ts.isPropertyAccessExpression(target.expression) &&
          isThis(target.expression.expression) &&
          target.expression.name.text === "layerRegistry" &&
          ["insertAt", "prepend", "moveToFront"].includes(target.name.text) &&
          !REGISTRY_FUNNELS.has(enclosing(node, sf))
        ) {
          out.push(`${file}:${enclosing(node, sf)} — registry reorder bypass`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (full.endsWith(".ts")) {
        out[relative(ROOT, full).replace(/\\/g, "/")] = readFileSync(full, "utf8");
      }
    }
  };
  walk(JS);
  return out;
};

const ORDER_COMMANDS = "foliplus/js/control/LayerControl/domain/orderCommand.ts";
const ANCHOR = "  commitFolderMove(next: OrderDoc, persist = true): void {";

describe("order write funnel", () => {
  it("keeps every order doc write inside the funnel", () => {
    expect(violations(sources())).toEqual([]);
  });

  it("a direct doc write outside the funnel is RED (negative control)", () => {
    const map = sources();
    expect(map[ORDER_COMMANDS]).toContain(ANCHOR);
    map[ORDER_COMMANDS] = map[ORDER_COMMANDS].replace(
      ANCHOR,
      `${ANCHOR}\n    this.orderDoc = { nodes: {} };`,
    );
    expect(violations(map).some(h => h.includes("direct order doc assignment"))).toBe(
      true,
    );
  });

  it("a registry reorder bypass is RED (negative control)", () => {
    const map = sources();
    map[ORDER_COMMANDS] = map[ORDER_COMMANDS].replace(
      ANCHOR,
      `${ANCHOR}\n    this.layerRegistry.moveToFront(id);`,
    );
    expect(violations(map).some(h => h.includes("registry reorder bypass"))).toBe(true);
  });
});
