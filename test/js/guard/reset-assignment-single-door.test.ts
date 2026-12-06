// test/js/guard/reset-assignment-single-door — order Reset has one door.
//
// The panel's Reset Placement entry must reach controller.resetAssignments(),
// which funnels the reset through applyCommand({type:"reset"}). No UI module
// may write orderDoc/filters directly or issue a second reset command: either
// would let panel and registry disagree after one gesture.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");
const UI = resolve(JS, "control", "LayerControl", "ui");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => " ".repeat(m.length));

describe("reset-assignment single door", () => {
  it("only the menu calls resetAssignments and no UI writes orderDoc directly", () => {
    const callers: string[] = [];
    const directWrites: string[] = [];
    for (const file of walk(UI)) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      const src = codeOnly(readFileSync(file, "utf8"));
      if (src.includes("resetAssignments(")) callers.push(rel);
      if (/\borderDoc\s*(=|\.nodes)/.test(src) || /\bthis\.orderDoc\b/.test(src)) {
        directWrites.push(rel);
      }
    }
    expect(callers).toEqual([
      "foliplus/js/control/LayerControl/ui/overlayPanel/menu.ts",
    ]);
    expect(directWrites).toEqual([]);
  });

  it("exactly one UI action value carries the Reset entry", () => {
    const constSrc = readFileSync(
      resolve(JS, "control", "LayerControl", "const.ts"),
      "utf8",
    );
    // One RESET_* value inside the ACTION enum: a second door (e.g. a role
    // level "reset all") would bypass the per-layer funnel. STYLE_RESET_BTN
    // is a CSS class constant, not an action, so scope to the enum body.
    const actionBlock = constSrc.slice(
      constSrc.indexOf("const ACTION = {"),
      constSrc.indexOf("};", constSrc.indexOf("const ACTION = {")),
    );
    expect(actionBlock.match(/RESET_[A-Z_]+:/g)).toEqual(["RESET_ASSIGNMENT:"]);
  });
});
