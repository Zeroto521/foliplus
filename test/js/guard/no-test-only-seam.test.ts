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
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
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
    ts.isFunctionExpression(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isPropertySignature(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isShorthandPropertyAssignment(node) ||
    ts.isParameter(node) ||
    ts.isEnumMember(node) ||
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

/** A `// TEST-ONLY` (or tag) line comment; lowercase prose is documentation. */
const LINE_MARKER = /^\/\/\s*(?:TEST-ONLY|@test(?:-?only)?)\b/;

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
  const seenComments = new Set<number>();
  /** A leading or trailing `// TEST-ONLY` (or tag) line comment is a marker.
   *  Leading comments are the standing convention; a trailing marker on the
   *  same line as code is the same seam and must not slip past the scan. */
  const recordMarker = (range: ts.CommentRange): void => {
    if (
      range.kind !== ts.SyntaxKind.SingleLineCommentTrivia ||
      seenComments.has(range.pos) ||
      !LINE_MARKER.test(source.slice(range.pos, range.end))
    ) {
      return;
    }
    seenComments.add(range.pos);
    const { line } = sf.getLineAndCharacterOfPosition(range.pos);
    out.push({ file, symbol: "(line comment)", line: line + 1, reason: "marker" });
  };
  const visit = (node: ts.Node): void => {
    for (const range of ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []) {
      recordMarker(range);
    }
    for (const range of ts.getTrailingCommentRanges(source, node.getEnd()) ?? []) {
      recordMarker(range);
    }
    const name = declaredName(node);
    if (name !== null) {
      const byName = NAME_PATTERN.test(name);
      const byMarker = docsOf(node).some(doc => isMarker(doc, sf));
      if (byName || byMarker) {
        // The declaration's own line, not a decorator's.
        const at =
          (node as ts.NamedDeclaration).name?.getStart(sf) ?? node.getStart(sf);
        const { line } = sf.getLineAndCharacterOfPosition(at);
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
    // No allowlist: the persistence seams this guard found when it was written
    // were removed, not exempted, so any hit here is a new violation.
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

  it("reports the declaration line, not its decorator", () => {
    const source = [
      "class Host {",
      "  @sealed",
      "  recordStateForTests(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([
      { file: "x.ts", symbol: "recordStateForTests", line: 3, reason: "name" },
    ]);
  });

  it("flags a constructor parameter property", () => {
    const source =
      "class Host { constructor(private readonly resetForTests: () => void) {} }";
    expect(seamsInSource("x.ts", source)).toEqual([
      { file: "x.ts", symbol: "resetForTests", line: 1, reason: "name" },
    ]);
  });

  it("flags a shorthand property", () => {
    expect(seamsInSource("x.ts", "const o = { resetForTests };")).toEqual([
      { file: "x.ts", symbol: "resetForTests", line: 1, reason: "name" },
    ]);
  });

  it("flags a named function expression", () => {
    expect(
      seamsInSource("x.ts", "const f = function resetForTests(): void {};"),
    ).toEqual([{ file: "x.ts", symbol: "resetForTests", line: 1, reason: "name" }]);
  });

  it("flags an enum member", () => {
    expect(seamsInSource("x.ts", "enum Mode { resetForTests = 1 }")).toEqual([
      { file: "x.ts", symbol: "resetForTests", line: 1, reason: "name" },
    ]);
  });

  it("flags a TEST-ONLY line comment", () => {
    const source = [
      "class Host {",
      "  // TEST-ONLY: injected line marker.",
      "  seed(): void {}",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([
      { file: "x.ts", symbol: "(line comment)", line: 2, reason: "marker" },
    ]);
  });

  it("flags a trailing TEST-ONLY comment on the same line as code", () => {
    const source = [
      "class Host {",
      "  seed(): void {} // TEST-ONLY: trailing marker.",
      "}",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([
      { file: "x.ts", symbol: "(line comment)", line: 2, reason: "marker" },
    ]);
  });

  it("does not flag lowercase prose or a marker inside a string", () => {
    const source = [
      'const message = "// TEST-ONLY: not a comment";',
      "// clear() is a test-only reset; production never calls it.",
      "const clear = (): void => {};",
    ].join("\n");
    expect(seamsInSource("x.ts", source)).toEqual([]);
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
