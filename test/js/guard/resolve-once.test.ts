// The resolve-once guard: the document projection is a single read surface.
// One facade resolves the order document; control reuses its result for rows,
// z, branches and the folder view. A second resolve or a separate folder
// projection would let the panel and the registry disagree after one gesture.
// Both halves are pinned: the facade is called once (apply.ts), AND the effect
// sequence consumes that callback exactly once (effect.ts ctx.resolve()).
import { initFixture } from "../control/LayerControl/ui/fixture.js";
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");
const RESOLVE_DIR = resolve(JS, "core", "layer", "resolve");
const RUNTIME_DIR = resolve(JS, "core", "layer", "runtime");
const CONTROL_DIR = resolve(JS, "control", "LayerControl");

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
  for (const file of walkFiles(dir, { extensions: [".ts"] })) {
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
      "the facade is the only resolver in the resolve tier",
    ).toEqual(["foliplus/js/core/layer/resolve/view.ts x1"]);
    expect(inControl.files).toEqual([]);
  });

  it("calls the facade once in command and never in control", () => {
    const COMMAND_DIR = resolve(JS, "core", "layer", "command");
    const facade = countCalls(COMMAND_DIR, "resolveOrderViewOf(");
    // The pre-alias name: a direct import would bypass the facade pin above.
    const facadeOldName = countCalls(COMMAND_DIR, "resolveOrderView(");
    const facadeInControl = countCalls(CONTROL_DIR, "resolveOrderViewOf(");
    // The pre-alias name is the bypass the facade pin above cannot see: a raw
    // import in control would skip apply.ts entirely, so scan for it there too.
    const facadeOldNameInControl = countCalls(CONTROL_DIR, "resolveOrderView(");
    // The effect sequence must consume the resolve callback once: a second
    // ctx.resolve() is a second full projection the facade count cannot see.
    const effectResolve = countCalls(COMMAND_DIR, "ctx.resolve()");
    const presentInControl = countCalls(CONTROL_DIR, "presentOf(");
    const presentInCommand = countCalls(COMMAND_DIR, "presentOf(");
    const presentInResolve = countCalls(RESOLVE_DIR, "presentOf(");
    const derivedInResolve = countCalls(RESOLVE_DIR, "derivePresenceIndex(");
    const derivedInRuntime = countCalls(RUNTIME_DIR, "derivePresenceIndex(");
    expect(facade.files, "apply.ts is the only facade caller").toEqual([
      "foliplus/js/core/layer/command/apply.ts x1",
    ]);
    expect(facadeOldName.files, "import the apply.ts alias, not the raw name").toEqual(
      [],
    );
    expect(facadeInControl.files).toEqual([]);
    expect(facadeOldNameInControl.files).toEqual([]);
    expect(effectResolve.files, "effect.ts consumes resolve exactly once").toEqual([
      "foliplus/js/core/layer/command/effect.ts x1",
    ]);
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
  });

  it("derives the folder view from the same resolved view as the rows", () => {
    const { manager } = initFixture({});
    expect(manager.folderView).toBe(manager.orderView().folderView);
  });
});
