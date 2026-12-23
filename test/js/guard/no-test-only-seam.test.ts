// test/js/guard/no-test-only-seam - production code carries no test-only member.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
//
// A `*ForTests` method or a `TEST-ONLY` JSDoc marker on a production module is
// a seam that exists only for tests but ships in the bundle. The dead-barrel
// export gate cannot see it: it walks module exports, and a public method of a
// non-exported class (or a module-private helper) is neither. The persistence
// kernel's page-load reset and the revoke it calls are the only remaining
// seams; each is an exact allowlist entry with a stale assertion, so removing
// or renaming one turns this guard red instead of silently widening.
import { sourceFile } from "./shared/ast.js";
import { productionSources } from "./shared/source-scan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Existing seams, keyed `file|symbol`. Each reason says why it stays and what
 *  would remove it; an entry that no longer matches a seam is RED. */
const ALLOWED: Readonly<Record<string, string>> = {
  "foliplus/js/core/persistence/kernel.ts|resetForTests":
    "TEST-ONLY page-load simulation for the persistence fixtures; a real map's kernel dies with the map, and #2529 is refactoring it away",
  "foliplus/js/core/persistence/record.ts|revokeRecordState":
    "TEST-ONLY fixture revoke called by resetForTests; module-private, never exported, and it goes with the same refactor",
};

/** A member whose only reason to exist is a test. */
const NAME_PATTERN = /ForTest(s|ing)?$/;
/** Marker conventions at the start of a JSDoc block or as a tag. */
const MARKER_PATTERN = /^(?:TEST-ONLY|@test(?:-?only)?)\b/i;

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
  const out: Seam[] = [];
  /** JSDoc of a declaration; a const's comment belongs to its statement. */
  const docsOf = (node: ts.Node): readonly ts.JSDoc[] => {
    const carrier = ts.isVariableDeclaration(node) ? node.parent.parent : node;
    return "jsDoc" in carrier
      ? ((carrier as { jsDoc?: ts.NodeArray<ts.JSDoc> }).jsDoc ?? [])
      : [];
  };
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

/** Unallowlisted seams plus stale or non-committal allowlist entries. */
const seamProblems = (
  seams: readonly Seam[],
  allowed: Readonly<Record<string, string>> = ALLOWED,
): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const seam of seams) {
    const key = `${seam.file}|${seam.symbol}`;
    seen.add(key);
    const reason = allowed[key];
    if (reason === undefined) {
      problems.push(
        `${seam.file}:${seam.line}: ${seam.symbol} is test-only production surface (${seam.reason})`,
      );
    } else if (reason.trim().length < 20) {
      problems.push(`${key}: allowlist reason is not a reason`);
    }
  }
  for (const key of Object.keys(allowed)) {
    if (!seen.has(key)) problems.push(`${key}: stale allowlist entry`);
  }
  return problems;
};

describe("no test-only production seam", () => {
  const sources = productionSources(ROOT);
  const seams = [...sources].flatMap(([file, source]) => seamsInSource(file, source));

  it("scans the whole production tree and the allowlist is non-vacuous", () => {
    expect(sources.size).toBeGreaterThan(400);
    expect(Object.keys(ALLOWED).length).toBeGreaterThan(0);
    // The allowlist is exact: every entry is a seam that exists today. The
    // stale loop below proves the reverse.
    for (const key of Object.keys(ALLOWED)) {
      expect(seams.map(seam => `${seam.file}|${seam.symbol}`)).toContain(key);
    }
  });

  it("has no unallowlisted test-only member or marker", () => {
    expect(seamProblems(seams)).toEqual([]);
  });

  it("flags an injected *ForTests method on a non-exported class", () => {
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

  it("flags an injected TEST-ONLY JSDoc marker by file:line", () => {
    const record = sources.get("foliplus/js/core/persistence/record.ts") ?? "";
    const injected = `${record}\nclass InjectedMarker {\n  /** TEST-ONLY: injected. */\n  seed(): void {}\n}\n`;
    const found = seamsInSource("foliplus/js/core/persistence/record.ts", injected);
    const hit = found.find(seam => seam.symbol === "seed");
    expect(hit).toBeDefined();
    expect(hit?.line).toBeGreaterThan(record.split("\n").length);
    const newProblems = seamProblems(found).filter(
      problem => !problem.includes("stale allowlist entry"),
    );
    expect(newProblems).toEqual([
      `foliplus/js/core/persistence/record.ts:${hit?.line}: seed is test-only production surface (marker)`,
    ]);
  });

  it("stays green once the injected seam is gone", () => {
    expect(seamProblems(seams)).toEqual([]);
  });

  it("flags a new seam that has no allowlist entry", () => {
    const injected: Seam = {
      file: "foliplus/js/injected.ts",
      symbol: "stateForTests",
      line: 7,
      reason: "name",
    };
    expect(seamProblems([...seams, injected])).toEqual([
      "foliplus/js/injected.ts:7: stateForTests is test-only production surface (name)",
    ]);
  });

  it("flags a fake allowlist entry as stale", () => {
    expect(
      seamProblems(seams, {
        ...ALLOWED,
        "foliplus/js/gone.ts|goneForTests": "a reason long enough to pass",
      }),
    ).toContainEqual(expect.stringContaining("stale allowlist entry"));
  });

  it("flags an allowlisted seam that disappears or is renamed", () => {
    const renamed = seams.filter(seam => seam.symbol !== "resetForTests");
    expect(seamProblems(renamed)).toEqual([
      "foliplus/js/core/persistence/kernel.ts|resetForTests: stale allowlist entry",
    ]);
  });

  it("flags an allowlist reason that is only a label", () => {
    const [key] = Object.keys(ALLOWED);
    expect(seamProblems(seams, { [key]: "test" })).toContainEqual(
      expect.stringContaining("allowlist reason is not a reason"),
    );
  });
});
