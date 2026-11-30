// Static boundary for the layer-search mode: it consumes only public LayerAPI
// and event-bus symbols, never panel DOM/controller internals.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SEARCH_DIR = resolve(process.cwd(), "foliplus", "js", "control", "SearchControl");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

const violations = (src: string): string[] => {
  const bad: string[] = [];
  if (/from\s+\S*rowView\.js/.test(src)) bad.push("rowView import");
  if (/from\s+\S*roleBlocks/.test(src)) bad.push("roleBlocks import");
  if (/from\s+\S*\/core\/layer\/(?!index\.js)/.test(src)) {
    bad.push("deep core/layer import");
  }
  if (/data-layer-id|\.foliplus-layer-item/.test(src)) bad.push("panel DOM selector");
  return bad;
};

describe("search layer boundary guard", () => {
  it("keeps SearchControl free of panel DOM and core internals", () => {
    const hits = walk(SEARCH_DIR).flatMap(file =>
      violations(readFileSync(file, "utf8")).map(v => `${file}: ${v}`),
    );
    expect(hits).toEqual([]);
  });

  it("rejects a synthetic violation (counterexample)", () => {
    expect(
      violations('import { rowView } from "../LayerControl/ui/listPanel/rowView.js";'),
    ).toContain("rowView import");
    expect(violations('querySelector("[data-layer-id]")')).toContain(
      "panel DOM selector",
    );
  });
});
