// test/js/guard/no-test-only-seam - production code carries no test-only member.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
//
// A `*ForTests` method or a `TEST-ONLY` JSDoc marker on a production module is
// a seam that exists only for tests but ships in the bundle. The dead-barrel
// export gate cannot see it: it walks module exports, and a public method of a
// non-exported class (or a module-private helper) is neither. There is no
// allowlist on purpose: an existing seam is debt to remove, not an exception,
// so a new one cannot be legalised by adding a row here.
import { sourceFile } from "./shared/ast.js";
import { productionSources } from "./shared/source-scan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** A member whose only reason to exist is a test. */
const NAME_PATTERN = /ForTest(s|ing)?$/;
/** Marker conventions: the uppercase token anywhere in the block, or a tag.
 *  Prose written "test-only" in lower case is documentation, not a marker. */
const MARKER_PATTERN = /\bTEST-ONLY\b|@test(?:-?only)?\b/;

type Seam = {
  readonly file: string;
  readonly symbol: string;
  readonly line: number;
  readonly reason: "name" | "marker" | "name+marker";
};

/** The declared name of a node that can carry one, or null. */
const declaredName = (node: ts.Node): string | null => {
  if (
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isPropertySignature(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isVariableDeclaration(node)
  ) {
    return node.name && ts.isIdentifier(node.name) ? node.name.text : null;
  }
  return null;
};

/** JSDoc text without the delimiters and the leading `*` of each line. */
const commentText = (doc: ts.JSDoc, sf: ts.SourceFile): string =>
  doc
    .getText(sf)
    .replace(/^\/\*\*/, "")
    .replace(/\*\/$/, "")
    .split("\n")
    .map(line => line.replace(/^\s*\*?\s?/, ""))
    .join("\n")
    .trim();

const isMarker = (doc: ts.JSDoc, sf: ts.SourceFile): boolean =>
  MARKER_PATTERN.test(commentText(doc, sf));

/** Every named declaration that is test-only by name or by JSDoc marker. */
const seamsInSource = (file: string, source: string): Seam[] => {
  const sf = sourceFile(file, source);
  /** JSDoc of a declaration; a const's comment belongs to its statement. */
  const docsOf = (node: ts.Node): readonly ts.JSDoc[] => {
    const carrier = ts.isVariableDeclaration(node) ? node.parent.parent : node;
    return "jsDoc" in carrier
      ? ((carrier as { jsDoc?: ts.NodeArray<ts.JSDoc> }).jsDoc ?? [])
      : [];
  };
  const out: Seam[] = [];
  const visit = (node: ts.Node): void => {
    const name = declaredName(node);
    if (name !== null) {
      const byName = NAME_PATTERN.test(name);
      const byMarker = docsOf(node).some(doc => isMarker(doc, sf));
      if (byName || byMarker) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        out.push({
          file,
          symbol: name,
          line: line + 1,
          reason: byName && byMarker ? "name+marker" : byName ? "name" : "marker",
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** Every seam, as a `file:line` report. No allowlist: every hit is RED. */
const seamProblems = (seams: readonly Seam[]): string[] =>
  seams.map(
    seam =>
      `${seam.file}:${seam.line}: ${seam.symbol} is test-only production surface (${seam.reason})`,
  );

describe("no test-only production seam", () => {
  const sources = productionSources(ROOT);
  const seams = [...sources].flatMap(([file, source]) => seamsInSource(file, source));

  it("scans the whole production tree", () => {
    expect(sources.size).toBeGreaterThan(400);
    expect([...sources.keys()].every(file => file.startsWith("foliplus/js/"))).toBe(
      true,
    );
  });

  it("has no test-only production seam", () => {
    // Expected to be RED until the persistence seams are removed: this is the
    // assertion that says an existing seam is debt, not an exemption.
    expect(seamProblems(seams)).toEqual([]);
  });

  it("flags an injected recordStateForTests on a non-exported class", () => {
    const kernel = sources.get("foliplus/js/core/persistence/kernel.ts") ?? "";
    const injected = `${kernel}\nclass InjectedSeam {\n  recordStateForTests(): void {}\n}\n`;
    const found = seamsInSource("foliplus/js/core/persistence/kernel.ts", injected);
    const hit = found.find(seam => seam.symbol === "recordStateForTests");
    expect(hit).toBeDefined();
    expect(hit?.line).toBeGreaterThan(kernel.split("\n").length);
    expect(seamProblems(found)).toContainEqual(
      expect.stringContaining("recordStateForTests is test-only production surface"),
    );
  });

  it("flags resetForTests by both its name and its marker", () => {
    const source = [
      "class Kernel {",
      "  /** TEST-ONLY: reset. */",
      "  resetForTests(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("kernel.ts", source)).toEqual([
      { file: "kernel.ts", symbol: "resetForTests", line: 3, reason: "name+marker" },
    ]);
  });

  it("flags an injected TEST-ONLY JSDoc marker by file:line", () => {
    const record = sources.get("foliplus/js/core/persistence/record.ts") ?? "";
    const injected = `${record}\nclass InjectedMarker {\n  /** TEST-ONLY: injected. */\n  seed(): void {}\n}\n`;
    const found = seamsInSource("foliplus/js/core/persistence/record.ts", injected);
    const hit = found.find(seam => seam.symbol === "seed");
    expect(hit).toBeDefined();
    expect(hit?.line).toBeGreaterThan(record.split("\n").length);
    expect(seamProblems(found)).toContainEqual(
      `foliplus/js/core/persistence/record.ts:${hit?.line}: seed is test-only production surface (marker)`,
    );
  });

  it("does not flag a normal API whose name merely contains Test", () => {
    const source = [
      "class TestPanel {",
      "  testRunner(): void {}",
      "  latestValue(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([]);
  });

  it("does not treat prose mentioning test-only as a marker", () => {
    const source = [
      "class Host {",
      "  /** Bind the runtime. Not exported: the runtime is the test seam (a",
      "   *  test-only export would be a dead barrel export). */",
      "  bind(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([]);
  });

  it("finds a TEST-ONLY marker behind another comment line", () => {
    const source = [
      "class Host {",
      "  /** Explain the seam.",
      "   *  TEST-ONLY: still a marker on the declaration. */",
      "  seed(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([
      { file: "x.ts", symbol: "seed", line: 4, reason: "marker" },
    ]);
  });
});
