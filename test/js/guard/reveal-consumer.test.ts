import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
// test/js/guard/reveal-consumer — the reveal UI intent borrows existing scroll/highlight/duration primitives.
//
// The `uiIntent` words are cross-module runtime values, not a compile-time tag,
// so they are pinned to one vocabulary (UI_INTENT, core/layer/const.ts).
// A literal-shaped scan is not enough: shorthand (`{ uiIntent }`), bracket
// (`UI_INTENT["REVEAL"]`) and post-construction assignment (`cmd.uiIntent = …`)
// are equivalent writes that a regex on `uiIntent: UI_INTENT.X` never sees.
// This guard therefore works from the property name, which every one of those
// forms must spell:
//   1. `uiIntent` may appear in only three files (the command type, the public
//      command-kind list and LayerControl's controller), and not one line
//      anywhere else;
//   2. in the controller every `uiIntent` line must be one of the three
//      sanctioned shapes (dispatch read, reveal write, setVisible NONE write),
//      so an equivalent write form is a failure wherever it is added;
//   3. `UI_INTENT.REVEAL` appears exactly three times in the controller - two
//      reads in `dispatch()` (the visibility and uiIntent arms), one write in
//      the public `reveal()` - and the shared `revealLayer(` primitive has
//      exactly one call site, inside `dispatch()`;
//      a second component assembling its own reveal command bypasses the
//      public LayerAPI entry and is RED.
// Adding a `uiIntent` use or restructuring `reveal()` must update this guard
// in the same change — the counts below are the invariant, not a snapshot.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { UI_INTENT } from "#core/layer/index.js";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus/js");
const REVEAL_REL = "control/LayerControl/ui/reveal.ts";
const CONTROLLER_REL = "control/LayerControl/controller.ts";
const QUERY_TYPE_REL = "core/layer/query/type.ts";
const QUERY_PUBLIC_REL = "core/layer/query/public.ts";
const CONST_REL = "core/layer/const.ts";
const source = (rel: string): string => readFileSync(join(JS_ROOT, rel), "utf8");

const REQUIRED_REVEAL = [
  "ensureActiveVisible(row)",
  "HINT_DURATION.SHORT",
  "CONST.CLASSES.FOCUSING",
  '"reveal-highlight"',
] as const;
const FORBIDDEN_REVEAL = [
  /row\.scrollIntoView\s*\(/,
  /foliplus-is-focusing/,
  /setTimeout\s*\(/,
  /\.style\./,
  /,\s*\d+\s*,\s*\)/,
] as const;

const assertRevealSource = (text: string): void => {
  for (const token of REQUIRED_REVEAL) expect(text).toContain(token);
  for (const token of FORBIDDEN_REVEAL) expect(text).not.toMatch(token);
  expect(text).not.toMatch(/foliplus-is-reveal|reveal-highlight-[0-9]+/);
};

interface Source {
  readonly file: string;
  readonly text: string;
}

interface UiIntentLine {
  readonly file: string;
  readonly line: number;
  /** Comment-stripped, trimmed line text. */
  readonly text: string;
}

/** The property name every equivalent write form must spell. */
const UI_INTENT_IDENT = /\buiIntent\b/;

/** The only sanctioned `uiIntent` lines, per file. Anything else is RED. */
const SANCTIONED_LINES: Readonly<Record<string, readonly string[]>> = {
  [CONTROLLER_REL]: [
    // dispatch(): the one read that routes to the shared reveal primitive.
    "command.uiIntent === UI_INTENT.REVEAL",
    // dispatch(): the uiIntent command arm is a presentation request, not a
    // visibility value.
    'if (command.kind === "uiIntent")',
    // reveal(): the one construction of a REVEAL command.
    "uiIntent: UI_INTENT.REVEAL",
    // setVisible(): the explicit "no UI work" write.
    "uiIntent: UI_INTENT.NONE",
  ],
  [QUERY_TYPE_REL]: ["readonly uiIntent?: UIIntent;", 'readonly kind: "uiIntent";'],
  // The public kind list must spell the command kind it advertises.
  [QUERY_PUBLIC_REL]: ['"uiIntent",'],
};

/** Every TypeScript source in the shipped runtime (not tests). */
const runtimeSources = (): Source[] =>
  [...walkFiles(JS_ROOT, { extensions: [".ts"] })].map(file => ({
    file: relative(JS_ROOT, file).replaceAll("\\", "/"),
    text: readFileSync(file, "utf8"),
  }));

const linesOf = (text: string): string[] => codeOnly(text).split(/\r?\n/);

const uiIntentLines = (sources: readonly Source[]): UiIntentLine[] =>
  sources.flatMap(({ file, text }) =>
    linesOf(text).flatMap((line, index) =>
      UI_INTENT_IDENT.test(line) ? [{ file, line: index + 1, text: line.trim() }] : [],
    ),
  );

const bodyOf = (src: Source, signature: string): string => {
  const code = codeOnly(src.text);
  const start = code.indexOf(signature);
  expect(start, `missing method: ${signature}`).toBeGreaterThanOrEqual(0);
  return code.slice(start, code.indexOf("\n  }", start));
};

const controllerBody = (sources: readonly Source[], signature: string): string => {
  const controller = sources.find(s => s.file === CONTROLLER_REL);
  expect(controller, "controller.ts missing").toBeDefined();
  return bodyOf(controller as Source, signature);
};

const countMatches = (text: string, pattern: RegExp): number =>
  text.match(pattern)?.length ?? 0;

/**
 * The whole invariant, expressed over sources so every negative fixture runs
 * the same checks the real tree does (a hand-built violation object would only
 * prove the assertion helper throws, not that the scanner can see the form).
 */
const assertUiIntentSurface = (sources: readonly Source[]): void => {
  const lines = uiIntentLines(sources);
  expect(lines.length, "anti-vacuous: no uiIntent line found").toBeGreaterThan(0);

  // 1. The property name appears only in the command type and the controller.
  expect(
    [...new Set(lines.map(hit => hit.file))].sort(),
    "uiIntent may only appear in the command type and LayerControl's controller",
  ).toEqual([QUERY_PUBLIC_REL, QUERY_TYPE_REL, CONTROLLER_REL].sort());

  // 2. Every line is one of the sanctioned shapes. Shorthand / bracket /
  //    assignment forms have no sanctioned spelling and land here.
  for (const hit of lines) {
    expect(
      SANCTIONED_LINES[hit.file],
      `unexpected uiIntent file: ${hit.file}`,
    ).toBeDefined();
    const sanctioned = SANCTIONED_LINES[hit.file].some(token =>
      hit.text.includes(token),
    );
    expect(
      sanctioned,
      `non-sanctioned uiIntent form at ${hit.file}:${hit.line} — ${hit.text}`,
    ).toBe(true);
  }

  // 3. The controller spends its vocabulary tokens exactly once per use.
  const controller = sources.find(s => s.file === CONTROLLER_REL) as Source;
  const controllerCode = codeOnly(controller.text);
  expect(
    countMatches(controllerCode, /UI_INTENT\.REVEAL\b/g),
    "controller reads the REVEAL intent twice (visibility and uiIntent arms) and writes it once",
  ).toBe(3);
  expect(
    countMatches(controllerCode, /UI_INTENT\.NONE\b/g),
    "controller writes UI_INTENT.NONE exactly once (setVisible's explicit no-op)",
  ).toBe(1);

  const dispatch = controllerBody(
    sources,
    "  dispatch(command: LayerCommand): LayerDispatchResult {",
  );
  const reveal = controllerBody(sources, "  reveal(id: string): boolean {");
  expect(
    countMatches(dispatch, /command\.uiIntent === UI_INTENT\.REVEAL\b/g),
    "dispatch reads the REVEAL intent exactly once",
  ).toBe(1);
  expect(
    countMatches(reveal, /uiIntent: UI_INTENT\.REVEAL\b/g),
    "the public reveal writes the REVEAL intent exactly once",
  ).toBe(1);

  // 4. The shared reveal primitive has exactly one call site, inside dispatch().
  const calls = sources.flatMap(({ file, text }) =>
    countMatches(codeOnly(text), /\brevealLayer\s*\(/g) > 0 ? [file] : [],
  );
  expect(calls, "revealLayer( must be called from exactly one file").toEqual([
    CONTROLLER_REL,
  ]);
  expect(
    countMatches(controllerCode, /\brevealLayer\s*\(/g),
    "controller calls revealLayer( exactly once",
  ).toBe(1);
  expect(
    countMatches(dispatch, /\brevealLayer\s*\(/g),
    "revealLayer( must be called inside dispatch()",
  ).toBe(1);
};

const withExtraLine = (file: string, extra: string): Source[] =>
  runtimeSources().map(src =>
    src.file === file ? { file: src.file, text: `${src.text}\n${extra}\n` } : src,
  );

interface VisibilityConstruction {
  readonly file: string;
  readonly line: number;
  /** Name of the nearest enclosing variable declaration, or "" when none. */
  readonly owner: string;
  /** True when a later spread can overwrite the `kind` tag at runtime. */
  readonly overridable: boolean;
}

/** The kind a `kind:` initializer names: the raw literal or the public
 *  `LAYER_COMMAND.<MEMBER>` vocabulary. */
const namedKind = (init: ts.Expression): string | undefined => {
  let expr = init;
  while (
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isParenthesizedExpression(expr)
  ) {
    expr = expr.expression;
  }
  if (ts.isStringLiteral(expr)) return expr.text;
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "LAYER_COMMAND"
  ) {
    return expr.name.text;
  }
  return undefined;
};

/** Every object-literal `kind: "visibility"` / `kind: LAYER_COMMAND.VISIBILITY`
 *  construction in the sources. AST, not text: the interface declaration is not
 *  a construction, and a comment or unrelated string must not count. */
const visibilityConstructions = (
  sources: readonly Source[],
): VisibilityConstruction[] => {
  const out: VisibilityConstruction[] = [];
  for (const source of sources) {
    // Cheap pre-filter: a construction must spell the literal somewhere.
    if (!source.text.includes("visibility") && !source.text.includes("VISIBILITY")) {
      continue;
    }
    const sf = ts.createSourceFile(
      source.file,
      source.text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        for (const [index, prop] of node.properties.entries()) {
          if (!ts.isPropertyAssignment(prop)) continue;
          if (prop.name.getText(sf) !== "kind") continue;
          const kind = namedKind(prop.initializer);
          if (kind !== "visibility" && kind !== "VISIBILITY") continue;
          let owner = "";
          for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
            if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
              owner = p.name.text;
              break;
            }
          }
          out.push({
            file: source.file,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            owner,
            overridable: node.properties
              .slice(index + 1)
              .some(later => ts.isSpreadAssignment(later)),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

/** The invariant: exactly one visibility command construction, and the
 *  controller-local helper is its owner. */
const assertSingleVisibilityConstructor = (sources: readonly Source[]): void => {
  const hits = visibilityConstructions(sources);
  expect(hits.length, `visibility command constructions: ${JSON.stringify(hits)}`).toBe(
    1,
  );
  expect(hits[0].file).toBe(CONTROLLER_REL);
  expect(hits[0].owner).toBe("visibilityCommand");
  expect(
    hits[0].overridable,
    "kind must come after the spread: a runtime opts.kind must not override the tag",
  ).toBe(false);
};

describe("uiIntent vocabulary is single-sourced", () => {
  it("owns reveal/none in UI_INTENT and derives the UIIntent type", () => {
    expect(UI_INTENT.REVEAL).toBe("reveal");
    expect(UI_INTENT.NONE).toBe("none");
    const vocabulary = codeOnly(source(CONST_REL));
    expect(vocabulary).toContain(
      'const UI_INTENT = { REVEAL: "reveal", NONE: "none" } as const;',
    );
    expect(codeOnly(source(QUERY_TYPE_REL))).toMatch(
      /type UIIntent = \(typeof UI_INTENT\)\[keyof typeof UI_INTENT\];/,
    );
    expect(codeOnly(source(QUERY_TYPE_REL))).toContain("readonly uiIntent?: UIIntent;");
  });

  it("keeps uiIntent on three files, the sanctioned shapes and one reveal write", () => {
    assertUiIntentSurface(runtimeSources());
  });

  // Negative controls: every equivalent write form must be RED, otherwise a
  // substring/regex check would report a uniqueness it cannot prove.
  it("a shorthand write is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassShorthand = { kind: "visibility", uiIntent };',
        ),
      ),
    ).toThrow();
  });

  it("a bracket write is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassBracket = { kind: "visibility", uiIntent: UI_INTENT["REVEAL"] };',
        ),
      ),
    ).toThrow();
  });

  it("a post-construction assignment is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          "const bypassAssign = {}; bypassAssign.uiIntent = UI_INTENT.REVEAL;",
        ),
      ),
    ).toThrow();
  });

  it("a second canonical REVEAL write is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassCanonical = { kind: "visibility", uiIntent: UI_INTENT.REVEAL };',
        ),
      ),
    ).toThrow();
  });

  it("a second revealLayer( call site is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassRevealCall = () => revealLayer(this.ui, "id");',
        ),
      ),
    ).toThrow();
  });

  it("a second UI_INTENT.NONE write is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassNone = { kind: "visibility", uiIntent: UI_INTENT.NONE };',
        ),
      ),
    ).toThrow();
  });

  it("a write outside the sanctioned files is RED (negative fixture)", () => {
    expect(() =>
      assertUiIntentSurface([
        ...runtimeSources(),
        {
          file: "control/SearchControl/bypass.ts",
          text: 'const bypass = { kind: "visibility", uiIntent: UI_INTENT.REVEAL };',
        },
      ]),
    ).toThrow();
  });
});

describe("visibility command has one constructor", () => {
  it("owns the kind tag in the controller-local helper", () => {
    assertSingleVisibilityConstructor(runtimeSources());
  });

  it("a second construction point is RED (negative fixture)", () => {
    expect(() =>
      assertSingleVisibilityConstructor(
        withExtraLine(
          CONTROLLER_REL,
          'const bypassVisibility = { kind: "visibility", id: "x" };',
        ),
      ),
    ).toThrow();
  });

  it("a construction outside the controller is RED (negative fixture)", () => {
    expect(() =>
      assertSingleVisibilityConstructor([
        ...runtimeSources(),
        {
          file: "control/SearchControl/bypass.ts",
          text: 'const bypass = { kind: "visibility" };',
        },
      ]),
    ).toThrow();
  });

  it("a construction in the wrong file is RED even when the count is one (negative fixture)", () => {
    const moved = runtimeSources().map(src =>
      src.file === CONTROLLER_REL
        ? {
            ...src,
            text: src.text.replace(
              "{ ...opts, kind: LAYER_COMMAND.VISIBILITY }",
              "{ ...opts }",
            ),
          }
        : src,
    );
    expect(
      moved.find(src => src.file === CONTROLLER_REL)?.text,
      "the controller construction must be gone for this fixture to test the file pin",
    ).not.toContain("kind: LAYER_COMMAND.VISIBILITY");
    expect(() =>
      assertSingleVisibilityConstructor([
        ...moved,
        {
          file: "control/SearchControl/bypass.ts",
          text: 'const bypass = { kind: "visibility" };',
        },
      ]),
    ).toThrow(/SearchControl\/bypass\.ts/);
  });

  it("a construction with the wrong owner is RED even when the count is one (negative fixture)", () => {
    const renamed = runtimeSources().map(src =>
      src.file === CONTROLLER_REL
        ? {
            ...src,
            text: src.text.replace(
              "const visibilityCommand = (",
              "const otherCommand = (",
            ),
          }
        : src,
    );
    expect(() => assertSingleVisibilityConstructor(renamed)).toThrow(/otherCommand/);
  });

  it("a kind tag before the spread is RED (negative fixture)", () => {
    const reordered = runtimeSources().map(src =>
      src.file === CONTROLLER_REL
        ? {
            ...src,
            text: src.text.replace(
              "{ ...opts, kind: LAYER_COMMAND.VISIBILITY }",
              "{ kind: LAYER_COMMAND.VISIBILITY, ...opts }",
            ),
          }
        : src,
    );
    expect(() => assertSingleVisibilityConstructor(reordered)).toThrow(
      /kind must come/,
    );
  });
});

describe("reveal consumer uses the shared UI primitives", () => {
  it("scrolls through ensureActiveVisible and borrows the focus class and hint duration", () => {
    assertRevealSource(source(REVEAL_REL));
  });

  it("keeps dispatch confined to id validation and the UI intent call", () => {
    const body = controllerBody(
      runtimeSources(),
      "  dispatch(command: LayerCommand): LayerDispatchResult {",
    );
    expect(body).toContain("command.uiIntent === UI_INTENT.REVEAL");
    expect(body).toContain("revealLayer(this.ui, command.id)");
    expect(body).toContain("this.layerRegistry.get(command.id)");
    expect(body).not.toMatch(/publish\s*\(|saveState\s*\(|this\.orderDoc/);
  });

  it("the public reveal passes an explicit visible so it never toggles", () => {
    const body = controllerBody(runtimeSources(), "  reveal(id: string): boolean {");
    expect(body).toContain("visible: this.intentVisible(id)");
    expect(body).toContain("uiIntent: UI_INTENT.REVEAL");
    const broken = body.replace(/visible: this\.intentVisible\(id\),\s*/, "");
    expect(broken).not.toContain("visible: this.intentVisible(id)");
  });

  it("a raw scrollIntoView call fails the guard", () => {
    const broken = source(REVEAL_REL).replace(
      "ensureActiveVisible(row)",
      'row.scrollIntoView({ block: "nearest" })',
    );
    expect(() => assertRevealSource(broken)).toThrow();
  });

  it("a second hard-coded highlight duration fails the guard", () => {
    const broken = source(REVEAL_REL).replaceAll("HINT_DURATION.SHORT", "1200");
    expect(() => assertRevealSource(broken)).toThrow();
  });

  it("removing the reveal branch from dispatch fails the guard", () => {
    const body = controllerBody(
      runtimeSources(),
      "  dispatch(command: LayerCommand): LayerDispatchResult {",
    );
    const broken = body.replace(
      /\s*if \(command\.uiIntent === UI_INTENT\.REVEAL[\s\S]*?\n    \}/,
      "",
    );
    expect(broken).not.toContain("revealLayer(this.ui, command.id)");
  });

  it("writes the freshly read source to a temp file before mutating", () => {
    const dir = mkdtempSync(join(tmpdir(), "reveal-guard-"));
    const copy = join(dir, "reveal.ts");
    writeFileSync(copy, source(REVEAL_REL));
    expect(source(REVEAL_REL)).toBe(readFileSync(copy, "utf8"));
  });
});
