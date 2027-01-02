// test/js/guard/declared-present-option -- presentDeclared takes named options; no forwarding wrapper may return.
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const SELF = "test/js/guard/declared-present-option.test.ts";

/** Read the real tree once; every rule below sees only a file -> source map,
 *  so a synthetic map can drive the same rule without touching disk. */
const scan = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(dir, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

/** The rule: files outside this guard that still spell the retired wrapper. */
const wrapperSites = (files: Record<string, string>): string[] =>
  Object.entries(files)
    .filter(([file, src]) => file !== SELF && /\binsertDeclaredLayer\b/.test(src))
    .map(([file]) => file);

/** The rule: how many direct presentDeclared calls a source makes. */
const presentCalls = (src: string): number =>
  (src.match(/\bpresentDeclared\s*\(/g) ?? []).length;

describe("declared present options", () => {
  it("keeps registryRole/base as options with unchanged defaults", () => {
    const src = readFileSync(
      join(ROOT, "foliplus/js/core/layer/command/present.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /\{\s*registryRole\s*=\s*null,\s*base\s*=\s*PRESENT_BASE\.BOTTOM(?:,\s*force\s*=\s*false,?)?\s*\}\s*:\s*PresentDeclaredOptions\s*=\s*\{\}/,
    );
    expect(src).not.toMatch(/registryRole:\s*LayerRole\s*\|\s*null\s*=\s*null/);
  });

  it("has no insertDeclaredLayer wrapper or call in source or tests", () => {
    const files = {
      ...scan(join(ROOT, "foliplus", "js")),
      ...scan(join(ROOT, "test", "js")),
    };
    // Anti-vacuous: the walk really read both trees.
    expect(Object.keys(files).length).toBeGreaterThan(100);
    expect(wrapperSites(files)).toEqual([]);
  });

  it("reports a synthetic insertDeclaredLayer and ignores a legal name", () => {
    const injected = { "test/js/guard/fake.ts": "insertDeclaredLayer(opts);" };
    // The injection really reached the scanned map ...
    expect(Object.keys(injected)).toContain("test/js/guard/fake.ts");
    // ... and the rule reports it (RED if the rule is deleted or widened away).
    expect(wrapperSites(injected)).toEqual(["test/js/guard/fake.ts"]);
    // No false positive on the surviving name.
    expect(wrapperSites({ "test/js/guard/fake.ts": "insertDeclared(opts);" })).toEqual(
      [],
    );
  });

  it("calls presentDeclared with named options in the core run step", () => {
    const controller = readFileSync(
      join(ROOT, "foliplus/js/control/LayerControl/controller.ts"),
      "utf8",
    );
    // The controller now sends runtime facts through the present command; the
    // one direct builder call lives in the command run step, with named base.
    expect(controller).not.toMatch(/\bpresentDeclared\s*\(/);
    const src = readFileSync(
      join(ROOT, "foliplus/js/core/layer/command/dispatch.ts"),
      "utf8",
    );
    expect(presentCalls(src)).toBe(1);
    expect(src).toMatch(/presentDeclared\([\s\S]{0,300}?base: cmd\.input\.baseInsert/);
  });

  it("counts synthetic presentDeclared calls and accepts the legal shapes", () => {
    // A controller that called the builder directly would break the :0 pin.
    expect(presentCalls("presentDeclared({ base: 'bottom' });")).toBe(1);
    // Two calls in the run step would break the x1 pin.
    expect(presentCalls("presentDeclared(a); presentDeclared(b);")).toBe(2);
    // No false positive: a longer identifier is not the builder.
    expect(presentCalls("presentDeclaredOnce();")).toBe(0);
  });
});
