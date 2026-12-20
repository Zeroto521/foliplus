import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/order-write-funnel — order doc writes stay in the funnel, never a registry bypass.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus/js");
// setOrderDoc is the controller's one storage-seed port: the persistence parts
// never hold the doc, they replace it through that port.
const DOC_FUNNELS = new Set(["applyCommand", "setOrderDoc"]);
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
  ["orderDoc", "orderDocValue"].includes(node.name.text);

const isNodeWriteTarget = (node: ts.Expression): boolean =>
  ts.isElementAccessExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  isThis(node.expression.expression) &&
  ["orderDoc", "orderDocValue"].includes(node.expression.name.text) &&
  node.expression.getText().endsWith(".nodes");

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
  for (const full of walkFiles(JS, { extensions: [".ts"] })) {
    out[relative(ROOT, full).replace(/\\/g, "/")] = readFileSync(full, "utf8");
  }
  return out;
};

/** The enclosing functions that really own a direct order-doc write. */
const orderWriteOwners = (files: Record<string, string>): Set<string> => {
  const out = new Set<string>();
  for (const [file, src] of Object.entries(files)) {
    const sf = sourceFile(file, src);
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (isOrderDoc(node.left) || isNodeWriteTarget(node.left))
      ) {
        out.add(enclosing(node, sf));
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

const ORDER_COMMANDS = "foliplus/js/control/LayerControl/domain/orderCommand.ts";
const ANCHOR = "  commitFolderMove(next: OrderDoc, persist = true): void {";

/** Funnel names no write encloses any more: a silent permission for the next
 *  write inside a function that happens to carry that name. */
const staleFunnels = (
  owners: ReadonlySet<string>,
  funnels: Iterable<string> = DOC_FUNNELS,
): string[] => [...funnels].filter(name => !owners.has(name));

describe("order write funnel", () => {
  it("keeps every order doc write inside the funnel", () => {
    expect(violations(sources())).toEqual([]);
  });

  it("keeps every funnel name live (a stale name is RED)", () => {
    // A funnel name that no longer encloses a write is a silent permission for
    // the next write inside a function that happens to carry that name.
    expect(staleFunnels(orderWriteOwners(sources()))).toEqual([]);
  });

  it("reports a funnel name with no write (injected)", () => {
    const owners = orderWriteOwners(sources());
    expect(staleFunnels(owners)).toEqual([]);
    expect(staleFunnels(owners, [...DOC_FUNNELS, "ghostFunnel"])).toEqual([
      "ghostFunnel",
    ]);
  });

  it("a direct doc write outside the funnel is RED (negative control)", () => {
    const map = sources();
    expect(map[ORDER_COMMANDS]).toContain(ANCHOR);
    map[ORDER_COMMANDS] = map[ORDER_COMMANDS].replace(
      ANCHOR,
      `${ANCHOR}\n    this.orderDocValue = { nodes: {} };`,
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
