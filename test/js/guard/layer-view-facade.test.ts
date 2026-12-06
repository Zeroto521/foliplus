// The layer-view facade guard: the public LayerAPI view is one derived projection.
// applyDoc resolves once; view()/getLayer()/dispatch() must never open a second
// row model or re-sort the facade output.
import { initFixture } from "../control/LayerControl/ui/fixture.js";
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { LayerAPI, LayerViewLayer } from "#core/layer/index.js";

const ROOT = process.cwd();
const CONTROL_DIR = resolve(ROOT, "foliplus", "js", "control", "LayerControl");
const SEARCH_DIR = resolve(ROOT, "foliplus", "js", "control", "SearchControl");

const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => " ".repeat(m.length));

const countCalls = (dir: string, needle: string): string[] => {
  const hits: string[] = [];
  for (const file of walkFiles(dir, { extensions: [".ts"] })) {
    const n = codeOnly(readFileSync(file, "utf8")).split(needle).length - 1;
    if (n > 0) hits.push(`${relative(ROOT, file).replace(/\\/g, "/")} x${n}`);
  }
  return hits;
};

describe("layer view facade guard", () => {
  beforeEach(() => window.localStorage.clear());

  it("resolves the order document once in the command pipeline, never in control", () => {
    const commandDir = resolve(ROOT, "foliplus", "js", "core", "layer", "command");
    expect(countCalls(commandDir, "resolveOrderViewOf(")).toEqual([
      "foliplus/js/core/layer/command/apply.ts x1",
    ]);
    expect(countCalls(CONTROL_DIR, "resolveOrderViewOf(")).toEqual([]);
  });

  it("caches view() on the controller instead of resolving again", () => {
    const { manager } = initFixture({});
    const view = manager.view();
    expect(manager.view()).toBe(view);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.rows[0].order).toBe(0);
  });

  it("never re-sorts or re-parents view rows in SearchControl", () => {
    const src = [...walkFiles(SEARCH_DIR, { extensions: [".ts"] })]
      .map(file => readFileSync(file, "utf8"))
      .join("\n");
    expect(src).not.toMatch(/view\(\)\.rows[^\n]*\.sort\(/);
    expect(src).not.toMatch(/view\(\)\.rows[^\n]*parentKey\s*=/);
  });
});

const narrow = (api: LayerAPI): void => {
  const layer: LayerViewLayer | null | undefined = api.getLayer?.("x");
  if (layer) {
    // @ts-expect-error the narrow LayerViewLayer has no internal hooks
    void layer.layer;
  }
};
void narrow;
