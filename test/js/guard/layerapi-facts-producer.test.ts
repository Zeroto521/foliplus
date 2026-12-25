// test/js/guard/layerapi-facts-producer - the export-facts producer resolves by key.
//
// getExportFacts and the panes read it depends on must be O(1) per id: a linear
// `layers.find(...)` inside them turns one export walk into O(n^2), which the
// 10k-layer budget cannot absorb. The scan is a pure function over source text
// (TypeScript AST, so comments and strings never count), with the real
// production tree as the positive control: an empty target list fails before an
// empty hit list can pass.
import { sourceFile } from "./kit/ast.js";
import { walkProductionTs } from "./kit/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();

/** The producer entry points: both are public reads over the registry. */
const TARGETS = new Set(["getExportFacts", "getLayerPanes"]);

type Scan = { hits: string[]; targets: string[] };

/** Line hits of `...layers.find(` inside a target method, plus the target
 *  methods actually seen (the anti-vacuous half). Pure over its input so an
 *  injected string proves the RED without touching disk. */
const scan = (source: string, file = "probe.ts"): Scan => {
  const sf = sourceFile(file, source);
  const hits: string[] = [];
  const targets: string[] = [];
  const visit = (node: ts.Node, inTarget: boolean): void => {
    let here = inTarget;
    if (ts.isMethodDeclaration(node) && TARGETS.has(node.name.getText(sf))) {
      here = true;
      targets.push(node.name.getText(sf));
    }
    if (
      here &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "find" &&
      /(?:^|\.)layers$/.test(node.expression.expression.getText(sf))
    ) {
      hits.push(
        `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`,
      );
    }
    ts.forEachChild(node, child => visit(child, here));
  };
  visit(sf, false);
  return { hits, targets };
};

describe("export facts producer is key-addressed", () => {
  it("reads the real producer and forbids layers.find", () => {
    const found: Scan = { hits: [], targets: [] };
    for (const file of walkProductionTs(join(REPO, "foliplus/js"))) {
      const rel = file.slice(REPO.length + 1).replaceAll("\\", "/");
      const result = scan(readFileSync(file, "utf8"), rel);
      found.hits.push(...result.hits);
      found.targets.push(...result.targets);
    }
    // Anti-vacuous: a renamed/deleted producer fails here, not as an empty pass.
    expect(found.targets).toContain("getExportFacts");
    expect(found.targets).toContain("getLayerPanes");
    expect(found.hits).toEqual([]);
  });

  it("turns RED on layers.find in the producer (injected)", () => {
    const src = `class C {
      getExportFacts(id: string) { return this.layers.find(x => x.id === id); }
    }`;
    expect(scan(src).hits).toHaveLength(1);
    // The registry path is the accepted form, not a hit.
    const ok = `class C {
      getExportFacts(id: string) { return this.layerRegistry.get(id) ?? null; }
    }`;
    expect(scan(ok).hits).toEqual([]);
  });

  it("ignores comments and strings (no false positive)", () => {
    const src = `class C { getExportFacts(id: string) {
      // this.layers.find(...) is banned
      const s = "this.layers.find";
      return this.layerRegistry.get(id) ?? null;
    } }`;
    expect(scan(src).hits).toEqual([]);
    // Outside a target method the same call is not this guard's subject.
    const outside = `const first = (layers: string[]) => layers.find(Boolean);`;
    expect(scan(outside).hits).toEqual([]);
  });
});
