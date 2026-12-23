// test/js/guard/shared/ast.test.ts - the one parser and enclosing-function
// answer, including the two explicit options that keep funnel attribution and
// writer identity from silently disagreeing.
import { type EnclosingOptions, enclosing, scriptKindOf, sourceFile } from "./ast.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Enclosing function of every `target()` call, in source order. */
const owners = (source: string, options?: EnclosingOptions): string[] => {
  const sf = sourceFile("fixture.ts", source);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "target"
    ) {
      out.push(enclosing(node, sf, options));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

describe("sourceFile", () => {
  it("parses a .js source as JS and a .ts source as TS", () => {
    expect(scriptKindOf("x.js")).toBe(ts.ScriptKind.JS);
    expect(scriptKindOf("x.ts")).toBe(ts.ScriptKind.TS);
  });

  it("reuses a tree only for the same file and the same content", () => {
    const first = sourceFile("x.ts", "const a = 1;");
    expect(sourceFile("x.ts", "const a = 1;")).toBe(first);
    expect(sourceFile("x.ts", "const a = 2;")).not.toBe(first);
    expect(sourceFile("y.ts", "const a = 1;")).not.toBe(first);
  });
});

describe("enclosing", () => {
  const fixture = [
    "const topLevel = target();",
    "const arrowHelper = () => target();",
    "class Owner {",
    "  constructor() { target(); }",
    "  method(): void { target(); }",
    "  get accessor(): number { target(); return 1; }",
    "  set accessor(value: number) { target(); }",
    "}",
    "const callbackHost = {",
    "  slot: () => target(),",
    "};",
    "function registrar(): void { [1].forEach(() => target()); }",
  ].join("\n");

  it("names constructors, methods, accessors, bindings and the top-level sentinel", () => {
    expect(owners(fixture)).toEqual([
      "(top-level)",
      "arrowHelper",
      "constructor",
      "method",
      "accessor",
      "accessor",
      "slot",
      "registrar",
    ]);
  });

  it("keeps an inline callback with the method that registers it", () => {
    const source = [
      "function registrar(): void {",
      "  [1].forEach(() => target());",
      "}",
    ].join("\n");
    expect(owners(source)).toEqual(["registrar"]);
  });

  it("attributes an object-literal callback to its property by default", () => {
    const source = [
      "class Host {",
      "  run(): void {",
      "    const port = { slot: () => target() };",
      "    void port;",
      "  }",
      "}",
    ].join("\n");
    expect(owners(source)).toEqual(["slot"]);
  });

  it('moves an object-literal callback to its registrar with objectCallback: "registrar"', () => {
    const source = [
      "class Host {",
      "  run(): void {",
      "    const port = { slot: () => target() };",
      "    void port;",
      "  }",
      "}",
    ].join("\n");
    expect(owners(source, { objectCallback: "registrar" })).toEqual(["run"]);
  });

  it('climbs past a const-arrow with arrowBinding: "skip"', () => {
    const source = [
      "class Host {",
      "  run(): void {",
      "    const helper = () => target();",
      "    helper();",
      "  }",
      "}",
    ].join("\n");
    expect(owners(source)).toEqual(["helper"]);
    expect(owners(source, { arrowBinding: "skip" })).toEqual(["run"]);
  });
});
