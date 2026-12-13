// The resolve-once guard: the document projection is a single read surface.
// One facade resolves the order document; control reuses its result for rows,
// z, branches and the folder view. A second resolve or a separate folder
// projection would let the panel and the registry disagree after one gesture.
// Both halves are pinned: the facade is called once (apply.ts), AND the effect
// sequence consumes that callback exactly once (effect.ts ctx.resolve()).
// The counting runs over the WHOLE foliplus/js tree: a second call in any tier
// (model, query, ui, control, another core dir) is as red as one in command.
import { initFixture } from "../control/LayerControl/ui/fixture.js";
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = resolve(ROOT, "foliplus", "js");

// codeOnly comes from shared/vocabulary-scan: the stripper is string-aware,
// so a // inside a string never hides a call after it.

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
  // Files pin sorted: the walk order must not decide a pin.
  files.sort();
  return { total, files };
};

/** Every .ts under foliplus/js, so the pins below are tree-wide. */
const countCalls = (needle: string) => countMatches(sourcesOf(JS), needle);

// A pin of 0 is a decision, not an absence: the needle is expected to have no
// call site. If a legitimate new call appears, register it in the pin (and in
// the injected-RED case) instead of deleting the needle or widening the scope.

/** The same counter for one directory (used by the temporary-file probe). */
const countCallsIn = (dir: string, needle: string) =>
  countMatches(sourcesOf(dir), needle);

describe("resolve-once", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("pins the resolver and the presence derivation tree-wide", () => {
    // invariant-red: test:pins the resolver and the presence derivation tree-wide
    expect(countCalls("resolveView(").files, "the facade is the only resolver").toEqual(
      ["foliplus/js/core/layer/resolve/view.ts x1"],
    );
    // Presence is derived once by the runtime presence module and consumed by
    // the resolve facade; no caller injects a second set. The module's own
    // standalone predicate helper was retired, so the definition is its only
    // remaining internal reference.
    expect(countCalls("derivePresenceIndex(").files).toEqual([
      "foliplus/js/core/layer/resolve/view.ts x1",
    ]);
    expect(countCalls("presentOf(").files).toEqual([]);
    expect(countCalls("projectFolderViewOf(").files).toEqual([]);
  });

  it("calls the facade once and consumes it once", () => {
    expect(
      countCalls("resolveOrderViewOf(").files,
      "apply.ts is the only facade caller",
    ).toEqual(["foliplus/js/core/layer/command/apply.ts x1"]);
    // The pre-alias name: a direct import would bypass the facade pin above.
    expect(countCalls("resolveOrderView(").files).toEqual([]);
    // The effect sequence must consume the resolve callback once: a second
    // ctx.resolve() is a second full projection the facade count cannot see.
    expect(
      countCalls("ctx.resolve()").files,
      "effect.ts consumes resolve exactly once",
    ).toEqual(["foliplus/js/core/layer/command/effect.ts x1"]);
  });

  it("turns RED on a second resolve in a directory the old scope never read", () => {
    // model/ was outside the old RESOLVE/RUNTIME/CONTROL/COMMAND scope: a
    // second facade call there must still be counted.
    const sources = sourcesOf(JS);
    const file = "foliplus/js/core/layer/model/doc.ts";
    const injected = {
      ...sources,
      [file]: `${sources[file]}\nvoid (() => resolveOrderViewOf(null as never, null as never));`,
    };
    expect(countMatches(injected, "resolveOrderViewOf(").files).toEqual([
      "foliplus/js/core/layer/command/apply.ts x1",
      "foliplus/js/core/layer/model/doc.ts x1",
    ]);
  });

  it("turns RED on a second resolve in the effect sequence", () => {
    const sources = sourcesOf(JS);
    const file = "foliplus/js/core/layer/command/effect.ts";
    expect(countMatches(sources, "ctx.resolve()").files).toEqual([`${file} x1`]);
    // A second consumption is exactly what the facade pin above must catch;
    // the counter has to see it, not just the happy path.
    const injected = {
      ...sources,
      [file]: `${sources[file]}\nvoid (() => ctx.resolve());`,
    };
    expect(countMatches(injected, "ctx.resolve()").files).toEqual([`${file} x2`]);
  });

  it("counts a call after a // inside a string (shared stripper)", () => {
    // The local regex stripper truncated a line at the // of a URL, so a real
    // call after it was invisible. The guard must use the shared, string-aware
    // codeOnly from guard/shared/vocabulary-scan instead of a second copy.
    const dir = mkdtempSync(join(tmpdir(), "resolve-once-probe-"));
    try {
      writeFileSync(
        join(dir, "probe.ts"),
        'const url = "http://example.test"; resolveOrderViewOf(doc);\n',
      );
      expect(countCallsIn(dir, "resolveOrderViewOf(").total).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("derives the folder view from the same resolved view as the rows", () => {
    const { manager } = initFixture({});
    expect(manager.folderView).toBe(manager.orderView().folderView);
  });
});
