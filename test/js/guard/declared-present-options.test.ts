// test/js/guard/declared-present-options — presentDeclared takes named options; no forwarding wrapper may return.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

const scan = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(dir, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

describe("declared present options", () => {
  it("keeps registryRole/base as options with unchanged defaults", () => {
    const src = readFileSync(
      join(ROOT, "foliplus/js/core/layer/command/present.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /\{\s*registryRole\s*=\s*null,\s*base\s*=\s*"bottom"(?:,\s*force\s*=\s*false)?\s*\}\s*:\s*PresentDeclaredOptions\s*=\s*\{\}/,
    );
    expect(src).not.toMatch(/registryRole:\s*LayerRole\s*\|\s*null\s*=\s*null/);
  });

  it("has no insertDeclaredLayer wrapper or call in source or tests", () => {
    const files = {
      ...scan(join(ROOT, "foliplus", "js")),
      ...scan(join(ROOT, "test", "js")),
    };
    const self = "test/js/guard/declared-present-options.test.ts";
    for (const [file, src] of Object.entries(files)) {
      if (file === self) continue;
      expect(src, `${file}: insertDeclaredLayer still present`).not.toMatch(
        /\binsertDeclaredLayer\b/,
      );
    }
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
    const calls = src.match(/\bpresentDeclared\s*\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(src).toMatch(/presentDeclared\([\s\S]{0,300}?base: cmd\.input\.baseInsert/);
  });
});
