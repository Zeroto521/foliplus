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
const COMMAND_DIR = resolve(JS, "core", "layer", "command");

// Preserve line structure while blanking comments: a prose mention of
// resolveView in a JSDoc is not a call site.
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => " ".repeat(m.length));

/** One directory's sources keyed by repo-relative path. Keeping the counting
 *  below pure lets the injected-RED case feed a mutated copy through the same
 *  rules the real tree uses. */
const sourcesOf = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(dir, { extensions: [".ts"] })) {
    out[relative(ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const countMatches = (
  sources: Record<string, string>,
  needle: string,
): { total: number; files: string[] } => {
  let total = 0;
  const files: string[] = [];
  for (const [rel, src] of Object.entries(sources)) {
    const hit = codeOnly(src).split(needle).length - 1;
    if (hit > 0) {
      total += hit;
      files.push(`${rel} x${hit}`);
    }
  }
  return { total, files };
};

const countCalls = (dir: string, needle: string) =>
  countMatches(sourcesOf(dir), needle);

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
    const facade = countCalls(COMMAND_DIR, "resolveOrderViewOf(");
    // The pre-alias name: a direct import would bypass the facade pin above.
    const facadeOldName = countCalls(COMMAND_DIR, "resolveOrderView(");
    const facadeInControl = countCalls(CONTROL_DIR, "resolveOrderViewOf(");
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

  it("turns RED on a second resolve in the effect sequence", () => {
    const command = sourcesOf(COMMAND_DIR);
    const file = "foliplus/js/core/layer/command/effect.ts";
    expect(countMatches(command, "ctx.resolve()").files).toEqual([`${file} x1`]);
    // A second consumption is exactly what the facade pin above must catch;
    // the counter has to see it, not just the happy path.
    const injected = {
      ...command,
      [file]: `${command[file]}\nvoid (() => ctx.resolve());`,
    };
    expect(countMatches(injected, "ctx.resolve()").files).toEqual([`${file} x2`]);
  });

  it("derives the folder view from the same resolved view as the rows", () => {
    const { manager } = initFixture({});
    expect(manager.folderView).toBe(manager.orderView().folderView);
  });
});
