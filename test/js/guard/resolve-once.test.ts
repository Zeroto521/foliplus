// The resolve-once guard: the document projection is a single read surface.
// One facade resolves the order document; control reuses its result for rows,
// z, branches and the folder view. A second resolve or a separate folder
// projection would let the panel and the registry disagree after one gesture.
import { initFixture } from "../control/LayerControl/ui/fixture.js";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");
const RESOLVE_DIR = resolve(JS, "core", "layer", "resolve");
const RUNTIME_DIR = resolve(JS, "core", "layer", "runtime");
const CONTROL_DIR = resolve(JS, "control", "LayerControl");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

// Preserve line structure while blanking comments: a prose mention of
// resolveView in a JSDoc is not a call site.
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => " ".repeat(m.length));

const countCalls = (
  dir: string,
  needle: string,
): { total: number; files: string[] } => {
  let total = 0;
  const files: string[] = [];
  for (const file of walk(dir)) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const hit = codeOnly(readFileSync(file, "utf8")).split(needle).length - 1;
    if (hit > 0) {
      total += hit;
      files.push(`${rel} x${hit}`);
    }
  }
  return { total, files };
};

describe("resolve-once", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("calls resolveView in the resolve tier only, never in control", () => {
    const inResolve = countCalls(RESOLVE_DIR, "resolveView(");
    const inControl = countCalls(CONTROL_DIR, "resolveView(");
    expect(
      inResolve.files,
      "the facade and its compatibility wrapper own the resolver",
    ).toEqual(["foliplus/js/core/layer/resolve/view.ts x2"]);
    expect(inControl.files).toEqual([]);
  });

  it("calls the facade once in command and never in control", () => {
    const COMMAND_DIR = resolve(JS, "core", "layer", "command");
    const facade = countCalls(COMMAND_DIR, "resolveOrderViewOf(");
    const facadeInControl = countCalls(CONTROL_DIR, "resolveOrderViewOf(");
    const presentInControl = countCalls(CONTROL_DIR, "presentOf(");
    const presentInCommand = countCalls(COMMAND_DIR, "presentOf(");
    const presentInResolve = countCalls(RESOLVE_DIR, "presentOf(");
    const derivedInResolve = countCalls(RESOLVE_DIR, "derivePresenceIndex(");
    const derivedInRuntime = countCalls(RUNTIME_DIR, "derivePresenceIndex(");
    const folder = countCalls(CONTROL_DIR, "projectFolderViewOf(");
    expect(facade.files, "apply.ts is the only facade caller").toEqual([
      "foliplus/js/core/layer/command/apply.ts x1",
    ]);
    expect(facadeInControl.files).toEqual([]);
    expect(presentInControl.files).toEqual([]);
    // Presence is derived once by the runtime presence module and consumed
    // by the resolve facade; no caller injects a second set.
    expect(presentInCommand.files).toEqual([]);
    expect(presentInResolve.files).toEqual([]);
    expect(derivedInResolve.files).toEqual([
      "foliplus/js/core/layer/resolve/view.ts x1",
    ]);
    expect(derivedInRuntime.files).toEqual([
      "foliplus/js/core/layer/runtime/presence.ts x1",
    ]);
    expect(folder.files).toEqual([]);
  });

  it("derives the folder view from the same resolved view as the rows", () => {
    const { manager } = initFixture({});
    expect(manager.folderView).toBe(manager.orderView().folderView);
  });
});
