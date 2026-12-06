// test/js/script/import-boundary.scanner.test.ts — the shared declaration
// scanner: line numbers and the import/export spellings it must see.
import { readRealImports } from "./import-boundary.shared.js";
import { describe, expect, it } from "vitest";

describe("readRealImports line numbers", () => {
  it("sees side-effect imports and cross-line dynamic imports", () => {
    expect(readRealImports('import "#core/layer/model/doc.js";')).toEqual([
      {
        spec: "#core/layer/model/doc.js",
        line: 1,
        typeOnly: false,
        valueBindings: [],
      },
    ]);
    const crossLine = 'const p = import(\n  "#core/layer/model/doc.js"\n);';
    expect(readRealImports(crossLine)).toEqual([
      {
        spec: "#core/layer/model/doc.js",
        line: 1,
        typeOnly: false,
        valueBindings: [],
      },
    ]);
  });

  it("sees dynamic import() and import-equals specifiers", () => {
    const src = [
      'const a = await import("#core/layer/model/doc.js");',
      'import x = require("#core/layer/command/apply.js");',
      '// const b = import("#core/nope/comment.js");',
    ].join("\n");
    expect(readRealImports(src)).toEqual([
      {
        spec: "#core/layer/model/doc.js",
        line: 1,
        typeOnly: false,
        valueBindings: [],
      },
      {
        spec: "#core/layer/command/apply.js",
        line: 2,
        typeOnly: false,
        valueBindings: [],
      },
    ]);
  });

  it("counts lines from the newline index, ignoring comments and strings", () => {
    const src = [
      '// import { hidden } from "#core/nope/comment.js";',
      "",
      'import { a } from "#core/layer/intent.js";',
      "const s = \"import z from '#core/string/nope.js'\";",
      "  import type { B } from '#core/layer/runtime/walkLeaf.js';",
    ].join("\n");
    expect(readRealImports(src)).toEqual([
      {
        spec: "#core/layer/intent.js",
        line: 3,
        typeOnly: false,
        valueBindings: ["a"],
      },
      {
        spec: "#core/layer/runtime/walkLeaf.js",
        line: 5,
        typeOnly: true,
        valueBindings: [],
      },
    ]);
  });

  it("sees re-exports and their bindings", () => {
    const src = [
      'export { a } from "#core/layer/intent.js";',
      'export type { B } from "#core/layer/runtime/walkLeaf.js";',
      'export * from "#core/layer/model/doc.js";',
      'export { type C, d as e } from "#core/layer/command/apply.js";',
    ].join("\n");
    expect(readRealImports(src)).toEqual([
      {
        spec: "#core/layer/intent.js",
        line: 1,
        typeOnly: false,
        valueBindings: ["a"],
      },
      {
        spec: "#core/layer/runtime/walkLeaf.js",
        line: 2,
        typeOnly: true,
        valueBindings: [],
      },
      {
        spec: "#core/layer/model/doc.js",
        line: 3,
        typeOnly: false,
        valueBindings: ["*"],
      },
      {
        spec: "#core/layer/command/apply.js",
        line: 4,
        typeOnly: false,
        valueBindings: ["e"],
      },
    ]);
  });
});
