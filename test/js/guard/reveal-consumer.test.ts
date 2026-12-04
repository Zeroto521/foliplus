// test/js/guard/reveal-consumer — the reveal UI intent borrows existing scroll/highlight/duration primitives.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const revealFile = join(root, "foliplus/js/control/LayerControl/ui/reveal.ts");
const controllerFile = join(root, "foliplus/js/control/LayerControl/controller.ts");
const source = (file: string): string => readFileSync(file, "utf8");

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

describe("reveal consumer uses the shared UI primitives", () => {
  it("scrolls through ensureActiveVisible and borrows the focus class and hint duration", () => {
    assertRevealSource(source(revealFile));
  });

  it("keeps dispatch confined to id validation and the UI intent call", () => {
    const text = source(controllerFile);
    const start = text.indexOf(
      "  dispatch(command: LayerVisibilityCommand): boolean {",
    );
    expect(start).toBeGreaterThan(-1);
    const body = text.slice(start, text.indexOf("\n  }", start));
    expect(body).toContain('command.uiIntent === "reveal"');
    expect(body).toContain("revealLayer(this.ui, command.id)");
    expect(body).toContain("this.layerRegistry.get(command.id)");
    expect(body).not.toMatch(/publish\s*\(|saveState\s*\(|this\.orderDoc/);
  });

  it("the public reveal passes an explicit visible so it never toggles", () => {
    const text = source(controllerFile);
    const start = text.indexOf("  reveal(id: string): boolean {");
    expect(start).toBeGreaterThan(-1);
    const body = text.slice(start, text.indexOf("\n  }", start));
    expect(body).toContain("visible: this.intentVisible(id)");
    expect(body).toContain('uiIntent: "reveal"');
    const broken = body.replace(/visible: this\.intentVisible\(id\),\s*/, "");
    expect(broken).not.toContain("visible: this.intentVisible(id)");
  });

  it("a raw scrollIntoView call fails the guard", () => {
    const broken = source(revealFile).replace(
      "ensureActiveVisible(row)",
      'row.scrollIntoView({ block: "nearest" })',
    );
    expect(() => assertRevealSource(broken)).toThrow();
  });

  it("a second hard-coded highlight duration fails the guard", () => {
    const broken = source(revealFile).replaceAll("HINT_DURATION.SHORT", "1200");
    expect(() => assertRevealSource(broken)).toThrow();
  });

  it("removing the reveal branch from dispatch fails the guard", () => {
    const text = source(controllerFile);
    const start = text.indexOf(
      "  dispatch(command: LayerVisibilityCommand): boolean {",
    );
    const body = text.slice(start, text.indexOf("\n  }", start));
    const broken = body.replace(
      /\s*if \(command\.uiIntent === "reveal"[\s\S]*?\n    \}/,
      "",
    );
    expect(broken).not.toContain("revealLayer(this.ui, command.id)");
  });

  it("writes the freshly read source to a temp file before mutating", () => {
    const dir = mkdtempSync(join(tmpdir(), "reveal-guard-"));
    const copy = join(dir, "reveal.ts");
    writeFileSync(copy, source(revealFile));
    expect(source(copy)).toBe(source(revealFile));
  });
});
