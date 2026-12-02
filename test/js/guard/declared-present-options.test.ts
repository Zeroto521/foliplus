// test/js/guard/declared-present-options — presentDeclared takes named options; no forwarding wrapper may return.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}

const scan = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walk(dir)) {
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

  it("calls presentDeclared directly with named options in the controller", () => {
    const src = readFileSync(
      join(ROOT, "foliplus/js/control/LayerControl/controller.ts"),
      "utf8",
    );
    // Two direct calls, no wrapper: late registration (named base) and the
    // explicit reset funnel (named force). Both keep options named at the call
    // site so a positional argument cannot silently flip the insert edge.
    const calls = src.match(/\bpresentDeclared\s*\(/g) ?? [];
    expect(calls).toHaveLength(2);
    expect(src).toMatch(/let nextDoc = presentDeclared\([\s\S]{0,300}?\{\s*base:/);
    expect(src).toMatch(
      /next = presentDeclared\([\s\S]{0,300}?\{\s*registryRole:[\s\S]{0,120}?force:\s*true/,
    );
  });
});
