// test/js/guard/panel-rank-single-source — every panel priority comes from the one rank table.
// A new panel whose id is absent from RANK_KEY_OF_ID, a hand-filled rank at a
// createPanel site, or a port that drops the rank all silently split the
// Escape/press priority into a second source. This guard fails on each.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OVERLAY_IDS, RANK_KEY_OF_ID, rankForId } from "#core/overlay/index.js";

const ROOT = process.cwd();
const CTRL_ROOT = resolve(ROOT, "foliplus", "js", "control");
const PORT = "foliplus/js/core/leaflet/panelOverlay.ts";

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = resolve(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** Panel sites: owner + localId literals inside a createPanel({...}) call. */
const panelSites = (): { file: string; owner: string; localId: string }[] => {
  const out: { file: string; owner: string; localId: string }[] = [];
  for (const file of walk(CTRL_ROOT)) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const m of src.matchAll(/createPanel\(\{([\s\S]*?)\}\)/g)) {
      const body = m[1];
      const owner = body.match(/owner:\s*"([^"]+)"/)?.[1];
      const localId = body.match(/localId:\s*"([^"]+)"/)?.[1];
      if (owner && localId) out.push({ file, owner, localId });
    }
  }
  return out;
};

describe("panel rank single source", () => {
  it("every createPanel site names an id registered in the one rank table", () => {
    const unregistered = panelSites()
      .filter(s => !Number.isFinite(rankForId(`${s.owner}.${s.localId}`)))
      .map(s => `${s.file}: ${s.owner}.${s.localId}`);
    expect(unregistered).toEqual([]);
  });

  it("no createPanel site hand-fills a rank number", () => {
    const handFilled: string[] = [];
    for (const file of walk(CTRL_ROOT)) {
      const src = stripComments(readFileSync(file, "utf8"));
      for (const m of src.matchAll(/createPanel\(\{([\s\S]*?)\}\)/g)) {
        if (/\brank:\s*\d/.test(m[1])) handFilled.push(file);
      }
    }
    expect(handFilled).toEqual([]);
  });

  it("the fold-panel port injects the central rank, never a hand-filled one", () => {
    const src = stripComments(readFileSync(resolve(ROOT, PORT), "utf8"));
    expect(src, "port derives pressPriority from rankForId").toMatch(
      /rankForId\(entry\.id\)/,
    );
    expect(src, "port must not hand-fill a number").not.toMatch(
      /pressPriority\s*[:=]\s*\d/,
    );
  });

  it("every fixed overlay id has a finite rank in the one table", () => {
    for (const id of Object.values(OVERLAY_IDS)) {
      expect(Number.isFinite(rankForId(id)), `${id} missing from rank table`).toBe(
        true,
      );
    }
  });

  it("every fold panel id is registered so the port rank is finite", () => {
    for (const id of ["search.panel", "measure.panel", "heatmap.panel"]) {
      expect(Number.isFinite(rankForId(id)), `${id} missing from rank table`).toBe(
        true,
      );
    }
  });

  it("detects an unregistered panel id (self-test)", () => {
    expect(Number.isFinite(rankForId("brand.new.panel"))).toBe(false);
    expect(rankForId("layer.focus")).toBe(rankForId("search.panel"));
  });
});
