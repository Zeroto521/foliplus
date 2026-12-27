// test/js/guard/host-double-cast.test.ts — the whole test tree declares its host
// doubles once: no test file reaches a fetch or 2D-context stand-in through a
// `as unknown as typeof fetch` / `as unknown as CanvasRenderingContext2D`
// double assertion. Both doubles come from the typed factories in
// test/js/hostDouble.fixture.ts — a real `Response` and one declared context
// subset — so tsc keeps checking what a suite claims a fake is.
//
// The scan is AST-based on purpose. A text match would count this file's own
// samples and comments, and an `as unknown as` inside a string literal is not an
// assertion at all; only the `AsExpression` pair decides. A full parse of the
// 11 MB test tree costs more than the 10 s test budget, so the compiler's token
// stream (which already skips comments, strings and regex literals) first picks
// the files that can carry the shape; the AST then makes the call.
//
// Scope and boundary: the two host double assertions above, over every `.ts` and
// `.tsx` file under `test/js` — not "every double assertion anywhere". Other
// `as unknown as` shapes (an untyped module boundary, a fixture stand-in for a
// DOM class) are out of this guard's subject and stay a review call.
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TEST_TREE = resolve(ROOT, "test/js");

/** The one home both doubles are declared in. */
const SHARED_DOUBLE = "test/js/hostDouble.fixture.ts";

/** The two host types a test may not reach by double assertion: each is the
 *  target of a `X as unknown as <target>` pair that told tsc the fake had
 *  nothing to prove against the host type it claims to be. */
const BANNED_TARGETS: ReadonlySet<string> = new Set([
  "typeof fetch",
  "CanvasRenderingContext2D",
]);

/** Anti-vacuous floor. Measured when this guard was widened from a 16-file list
 *  to the whole tree: 874 `.ts` files under `test/js`. The floor only catches an
 *  empty or mis-rooted walk — it is not a file census and does not track growth. */
const MIN_TEST_FILES = 800;

type Source = { readonly rel: string; readonly text: string };

/** Every test-tree source, repo-relative, read once so every assertion below
 *  judges the same bytes. */
const testSources = (): Source[] =>
  [...walkFiles(TEST_TREE, { extensions: [".ts", ".tsx"] })].sort().map(file => ({
    rel: relative(ROOT, file).replace(/\\/g, "/"),
    text: readFileSync(file, "utf8"),
  }));

/** Token-stream prefilter: does this file carry `as unknown as <host type>`?
 *
 *  The scanner reports code tokens only, so a comment or a string literal that
 *  spells the assertion is not a candidate. The state machine accepts the
 *  parenthesized spelling (`(x as unknown) as typeof fetch`) as well as the
 *  direct pair; a `)` after `unknown` stays pending until the second `as`. */
const mayCarryDoubleAssertion = (text: string): boolean => {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /* skipTrivia */ true,
    ts.LanguageVariant.Standard,
    text,
  );
  // 0 = nothing pending, 1 = saw `as`, 2 = saw `as unknown`,
  // 3 = saw `as unknown` plus its closing parens, 4 = saw the second `as`.
  let pending = 0;
  for (
    let kind = scanner.scan();
    kind !== ts.SyntaxKind.EndOfFileToken;
    kind = scanner.scan()
  ) {
    if (kind === ts.SyntaxKind.AsKeyword) {
      pending = pending >= 2 ? 4 : 1;
      continue;
    }
    if (kind === ts.SyntaxKind.UnknownKeyword) {
      pending = pending === 1 ? 2 : 0;
      continue;
    }
    if (pending === 3 && kind === ts.SyntaxKind.CloseParenToken) continue;
    if (pending === 4) {
      // The asserted target type starts here; a `typeof` query and the one
      // named host type are the only targets this guard owns. A `(` opens a
      // parenthesized target, which the AST walk unwraps and judges.
      if (kind === ts.SyntaxKind.TypeOfKeyword) return true;
      if (kind === ts.SyntaxKind.OpenParenToken) return true;
      if (
        kind === ts.SyntaxKind.Identifier &&
        scanner.getTokenText() === "CanvasRenderingContext2D"
      ) {
        return true;
      }
    }
    pending = pending === 2 && kind === ts.SyntaxKind.CloseParenToken ? 3 : 0;
  }
  return false;
};

const unwrapParens = (node: ts.Node): ts.Node => {
  let current: ts.Node = node;
  while (ts.isParenthesizedTypeNode(current) || ts.isParenthesizedExpression(current)) {
    current = ts.isParenthesizedTypeNode(current) ? current.type : current.expression;
  }
  return current;
};

/** The target type text of a `X as unknown as T` double assertion, or
 *  `undefined` when the expression is a single assertion. */
const doubleAssertionTarget = (
  node: ts.Node,
  sf: ts.SourceFile,
): string | undefined => {
  if (!ts.isAsExpression(node)) return undefined;
  const inner = unwrapParens(node.expression);
  if (!ts.isAsExpression(inner) || inner.type.kind !== ts.SyntaxKind.UnknownKeyword) {
    return undefined;
  }
  return unwrapParens(node.type).getText(sf);
};

/** Every banned double assertion in one source, as `rel:line: shape`. */
const findingsIn = ({ rel, text }: Source): string[] => {
  if (!mayCarryDoubleAssertion(text)) return [];
  const sf = sourceFile(rel, text);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    const target = doubleAssertionTarget(node, sf);
    if (target !== undefined && BANNED_TARGETS.has(target)) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      hits.push(`${rel}:${line + 1}: as unknown as ${target}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** Every banned double assertion in the given sources. */
const bannedDoubleAssertions = (sources: readonly Source[]): string[] =>
  sources.flatMap(findingsIn);

describe("host doubles keep their single typed declaration", () => {
  const sources = testSources();

  it("scans the whole test tree, not an empty or mis-rooted walk", () => {
    expect(sources.length).toBeGreaterThanOrEqual(MIN_TEST_FILES);
    // The shared fixture and this guard are both in the walk, so a relative-path
    // mistake cannot pass by scanning some other tree.
    const rels = sources.map(source => source.rel);
    expect(rels).toContain(SHARED_DOUBLE);
    expect(rels).toContain("test/js/guard/host-double-cast.test.ts");
    for (const { rel, text } of sources) {
      expect(text.length, `${rel} must be readable`).toBeGreaterThan(0);
    }
  });

  it("no test file re-widens a host double with a double assertion", () => {
    expect(bannedDoubleAssertions(sources)).toEqual([]);
  });

  it("the shared fixture declares each double once and asserts once", () => {
    const shared = readFileSync(resolve(ROOT, SHARED_DOUBLE), "utf8");
    expect(shared).toContain("const fetchResponse =");
    expect(shared).toContain("const jsonResponse =");
    expect(shared).toContain("const canvasContextDouble =");
    expect(bannedDoubleAssertions([{ rel: SHARED_DOUBLE, text: shared }])).toEqual([]);
    // The assertion itself, not the doc comment that names it: one place in the
    // fixture may declare the subset object to be the context.
    expect(shared.match(/ as CanvasContextDouble\b/g) ?? []).toHaveLength(1);
  });

  it("teeth: RED for either host type, GREEN for the typed factories and prose", () => {
    const injected: Source[] = [
      {
        rel: "injected.test.ts",
        text: "const f = vi.fn() as unknown as typeof fetch;\n",
      },
      {
        rel: "injected.test.ts",
        text: "const c = null as unknown as CanvasRenderingContext2D;\n",
      },
      {
        // The parenthesized spelling is the same assertion.
        rel: "injected.test.ts",
        text: "const p = (null as unknown) as typeof fetch;\n",
      },
    ];
    expect(bannedDoubleAssertions(injected)).toEqual([
      "injected.test.ts:1: as unknown as typeof fetch",
      "injected.test.ts:1: as unknown as CanvasRenderingContext2D",
      "injected.test.ts:1: as unknown as typeof fetch",
    ]);

    const typed: Source[] = [
      {
        rel: "typed.test.ts",
        text: [
          "const f = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}));",
          "const c = canvasContextDouble({ globalAlpha: 1 });",
          "const r = new Response(null, { status: 500 });",
          // Neither a comment nor a string literal is an assertion node, so the
          // prefilter must not even hand this file to the AST walk.
          "// x as unknown as typeof fetch in prose is not a double assertion",
          'const s = "as unknown as CanvasRenderingContext2D";',
        ].join("\n"),
      },
    ];
    expect(bannedDoubleAssertions(typed)).toEqual([]);
  });

  it("teeth: the token prefilter never hides a real pair", () => {
    expect(mayCarryDoubleAssertion("x as unknown as typeof fetch")).toBe(true);
    expect(mayCarryDoubleAssertion("x as unknown as CanvasRenderingContext2D")).toBe(
      true,
    );
    expect(mayCarryDoubleAssertion("(x as unknown) as typeof fetch")).toBe(true);
    expect(mayCarryDoubleAssertion("x as unknown")).toBe(false);
    expect(mayCarryDoubleAssertion("x as unknown as string")).toBe(false);
    expect(mayCarryDoubleAssertion("// x as unknown as typeof fetch")).toBe(false);
    expect(mayCarryDoubleAssertion('"x as unknown as typeof fetch"')).toBe(false);
  });
});
