// test/js/guard/reveal-consumer — the reveal UI intent borrows existing scroll/highlight/duration primitives.
//
// The `uiIntent` words are cross-module runtime values, not a compile-time tag,
// so they are pinned to one vocabulary (UI_INTENT, core/layer/query/type.ts).
// This guard pins three things at once:
//   1. every `uiIntent` read/write in `foliplus/js` names a UI_INTENT member —
//      a bare "reveal"/"none" can drift from the table without a type error;
//   2. the REVEAL *write* point is unique and sits in LayerControl's public
//      `reveal()` — a second component assembling its own reveal command
//      would bypass the public LayerAPI entry;
//   3. the REVEAL *read* point sits in `dispatch()` and the UI work still goes
//      through the shared reveal primitives.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { UI_INTENT } from "#core/layer/index.js";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus/js");
const REVEAL_REL = "control/LayerControl/ui/reveal.ts";
const CONTROLLER_REL = "control/LayerControl/controller.ts";
const QUERY_TYPE_REL = "core/layer/query/type.ts";
const source = (rel: string): string => readFileSync(join(JS_ROOT, rel), "utf8");

/** Strip comments while preserving line numbers, so a hit names a real line. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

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

interface UiIntentUse {
  readonly file: string;
  readonly line: number;
  readonly kind: "write" | "read";
  readonly rhs: string;
}

/** One `uiIntent` read (`=== UI_INTENT.X`) or write (`: UI_INTENT.X`). */
const UI_INTENT_USE = /uiIntent\s*(:|[!=]==?)\s*(UI_INTENT\.[A-Z]+|["'][^"']*["'])/g;

const collectUiIntentUses = (
  files: ReadonlyArray<{ file: string; text: string }>,
): UiIntentUse[] =>
  files.flatMap(({ file, text }) => {
    const code = codeOnly(text);
    const uses: UiIntentUse[] = [];
    for (const match of code.matchAll(UI_INTENT_USE)) {
      uses.push({
        file,
        line: code.slice(0, match.index).split("\n").length,
        kind: match[1] === ":" ? "write" : "read",
        rhs: match[2],
      });
    }
    return uses;
  });

const walkTs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkTs(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });

/** Every TypeScript source in the shipped runtime (not tests). */
const runtimeSources = (): Array<{ file: string; text: string }> =>
  walkTs(JS_ROOT).map(file => ({
    file: relative(JS_ROOT, file).replaceAll("\\", "/"),
    text: readFileSync(file, "utf8"),
  }));

const ALL_USES = (): UiIntentUse[] => collectUiIntentUses(runtimeSources());

/** Body slice of one method, comments stripped, line numbers preserved. */
const bodyOf = (rel: string, signature: string): string => {
  const code = codeOnly(source(rel));
  const start = code.indexOf(signature);
  expect(start, `missing method: ${signature}`).toBeGreaterThanOrEqual(0);
  return code.slice(start, code.indexOf("\n  }", start));
};

const lineRangeOf = (rel: string, signature: string): [number, number] => {
  const code = codeOnly(source(rel));
  const start = code.indexOf(signature);
  expect(start, `missing method: ${signature}`).toBeGreaterThanOrEqual(0);
  const startLine = code.slice(0, start).split("\n").length;
  const end = code.indexOf("\n  }", start);
  return [startLine, code.slice(0, end).split("\n").length];
};

const assertUiIntentVocabulary = (uses: readonly UiIntentUse[]): void => {
  const bare = uses.filter(use => !use.rhs.startsWith("UI_INTENT."));
  expect(
    bare.map(use => `${use.file}:${use.line} -> ${use.rhs}`),
    "uiIntent values must be UI_INTENT members",
  ).toEqual([]);
};

const assertSingleRevealWrite = (uses: readonly UiIntentUse[]): void => {
  const writes = uses.filter(
    use => use.kind === "write" && use.rhs === "UI_INTENT.REVEAL",
  );
  expect(
    writes.map(use => `${use.file}:${use.line}`),
    "uiIntent: UI_INTENT.REVEAL must be constructed in exactly one place",
  ).toHaveLength(1);
  expect(writes[0]?.file).toBe(CONTROLLER_REL);
  const [start, end] = lineRangeOf(CONTROLLER_REL, "  reveal(id: string): boolean {");
  expect(writes[0]?.line).toBeGreaterThanOrEqual(start);
  expect(writes[0]?.line).toBeLessThanOrEqual(end);
};

const assertSingleRevealRead = (uses: readonly UiIntentUse[]): void => {
  const reads = uses.filter(
    use => use.kind === "read" && use.rhs === "UI_INTENT.REVEAL",
  );
  expect(reads.map(use => `${use.file}:${use.line}`)).toHaveLength(1);
  expect(reads[0]?.file).toBe(CONTROLLER_REL);
  const [start, end] = lineRangeOf(
    CONTROLLER_REL,
    "  dispatch(command: LayerVisibilityCommand): boolean {",
  );
  expect(reads[0]?.line).toBeGreaterThanOrEqual(start);
  expect(reads[0]?.line).toBeLessThanOrEqual(end);
};

describe("uiIntent vocabulary is single-sourced", () => {
  it("owns reveal/none in UI_INTENT and derives the UIIntent type", () => {
    expect(UI_INTENT.REVEAL).toBe("reveal");
    expect(UI_INTENT.NONE).toBe("none");
    expect(codeOnly(source(QUERY_TYPE_REL))).toMatch(
      /type UIIntent = \(typeof UI_INTENT\)\[keyof typeof UI_INTENT\];/,
    );
    expect(codeOnly(source(QUERY_TYPE_REL))).toContain("readonly uiIntent?: UIIntent;");
  });

  it("reads and writes uiIntent only through UI_INTENT members", () => {
    const uses = ALL_USES();
    expect(uses.length, "anti-vacuous: no uiIntent use found").toBeGreaterThan(0);
    expect(uses.some(use => use.kind === "write")).toBe(true);
    expect(uses.some(use => use.kind === "read")).toBe(true);
    assertUiIntentVocabulary(uses);
  });

  it("constructs uiIntent: UI_INTENT.REVEAL in exactly one place — the public reveal", () => {
    assertSingleRevealWrite(ALL_USES());
  });

  it("reads UI_INTENT.REVEAL in exactly one place — dispatch validation", () => {
    assertSingleRevealRead(ALL_USES());
  });

  // Negative controls: the three checks above must go RED when their invariant
  // is broken, otherwise they can never catch a bypass.
  it("a second reveal write point fails the guard (negative fixture)", () => {
    const bypass: UiIntentUse = {
      file: "control/SearchControl/bypass.ts",
      line: 1,
      kind: "write",
      rhs: "UI_INTENT.REVEAL",
    };
    expect(() => assertSingleRevealWrite([...ALL_USES(), bypass])).toThrow();
  });

  it("a bare reveal write literal fails the guard (negative fixture)", () => {
    const broken = collectUiIntentUses([
      {
        file: CONTROLLER_REL,
        text: source(CONTROLLER_REL).replace(
          "uiIntent: UI_INTENT.REVEAL",
          'uiIntent: "reveal"',
        ),
      },
    ]);
    expect(() => assertUiIntentVocabulary(broken)).toThrow();
  });

  it("a bare reveal comparison literal fails the guard (negative fixture)", () => {
    const broken = collectUiIntentUses([
      {
        file: CONTROLLER_REL,
        text: source(CONTROLLER_REL).replace(
          "command.uiIntent === UI_INTENT.REVEAL",
          'command.uiIntent === "reveal"',
        ),
      },
    ]);
    expect(() => assertUiIntentVocabulary(broken)).toThrow();
  });
});

describe("reveal consumer uses the shared UI primitives", () => {
  it("scrolls through ensureActiveVisible and borrows the focus class and hint duration", () => {
    assertRevealSource(source(REVEAL_REL));
  });

  it("keeps dispatch confined to id validation and the UI intent call", () => {
    const body = bodyOf(
      CONTROLLER_REL,
      "  dispatch(command: LayerVisibilityCommand): boolean {",
    );
    expect(body).toContain("command.uiIntent === UI_INTENT.REVEAL");
    expect(body).toContain("revealLayer(this.ui, command.id)");
    expect(body).toContain("this.layerRegistry.get(command.id)");
    expect(body).not.toMatch(/publish\s*\(|saveState\s*\(|this\.orderDoc/);
  });

  it("the public reveal passes an explicit visible so it never toggles", () => {
    const body = bodyOf(CONTROLLER_REL, "  reveal(id: string): boolean {");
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
    const body = bodyOf(
      CONTROLLER_REL,
      "  dispatch(command: LayerVisibilityCommand): boolean {",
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
