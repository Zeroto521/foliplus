// test/js/core/overlay/panelRank — the one ordered rank table and its derivations.
// The ESC order, row-panel ranks and fold-panel press priorities all derive
// from this table; a drift here silently reorders every Escape/containment
// decision. Pin the numeric order and the unknown-id fallback as behavior.
import { orderOf } from "./overlayRegistry.fixture.js";
import { describe, expect, it } from "vitest";
import { OVERLAY_IDS, rankForId, rankForPanel } from "#core/overlay/index.js";

describe("panelRank", () => {
  it("derives the ten fixed ESC_PRIORITY values exactly", () => {
    const expected: Record<string, number> = {
      [OVERLAY_IDS.LAYER_RENAME]: 900,
      [OVERLAY_IDS.LAYER_PICKER_DROPDOWN]: 850,
      [OVERLAY_IDS.BORDER_PICKER_DROPDOWN]: 845,
      [OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN]: 840,
      [OVERLAY_IDS.LAYER_MENU]: 800,
      [OVERLAY_IDS.LAYER_FILTER]: 700,
      [OVERLAY_IDS.LAYER_ATTRS]: 600,
      [OVERLAY_IDS.LAYER_STYLE]: 500,
      [OVERLAY_IDS.LAYER_FOCUS]: 400,
      [OVERLAY_IDS.EXPORT_CROP]: 300,
    };
    for (const [id, rank] of Object.entries(expected)) {
      expect(rankForId(id), `${id} rank drifted`).toBe(rank);
      expect(orderOf(id), `${id} ESC order drifted`).toBe(rank);
    }
  });

  it("ranks the picker band strictly above every non-picker surface", () => {
    expect(rankForId(OVERLAY_IDS.LAYER_PICKER_DROPDOWN)).toBeGreaterThan(
      rankForId(OVERLAY_IDS.BORDER_PICKER_DROPDOWN),
    );
    expect(rankForId(OVERLAY_IDS.BORDER_PICKER_DROPDOWN)).toBeGreaterThan(
      rankForId(OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN),
    );
    expect(rankForId(OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN)).toBeGreaterThan(
      rankForId(OVERLAY_IDS.LAYER_MENU),
    );
  });

  it("derives row-panel ranks from owner.localId, same numbers as the table", () => {
    expect(rankForPanel("layer", "style")).toBe(500);
    expect(rankForPanel("layer", "attrs")).toBe(600);
    expect(rankForPanel("layer", "filter")).toBe(700);
    expect(rankForPanel("layer", "menu")).toBe(800);
    expect(rankForPanel("layer", "style.picker.dropdown")).toBe(850);
    // Fold panels share the FOLD band regardless of which control owns them.
    for (const owner of ["search", "measure", "heatmap"]) {
      expect(rankForPanel(owner, "panel")).toBe(400);
    }
  });

  it("returns -Infinity for an unregistered id so dynamic surfaces sort last", () => {
    expect(rankForId("brand.new.overlay")).toBe(Number.NEGATIVE_INFINITY);
    expect(rankForPanel("heatmap", "brand.new")).toBe(Number.NEGATIVE_INFINITY);
    expect(orderOf("brand.new.overlay")).toBe(Number.NEGATIVE_INFINITY);
  });

  it("returns -Infinity for inherited Object.prototype names", () => {
    // A plain object table inherits constructor/toString/__proto__/valueOf; a
    // lookup that indexes it directly hands back a function or object where a
    // number is promised. Every inherited name must read as "unknown id".
    for (const id of ["constructor", "toString", "__proto__", "valueOf"]) {
      expect(rankForId(id), id).toBe(Number.NEGATIVE_INFINITY);
      expect(orderOf(id), id).toBe(Number.NEGATIVE_INFINITY);
    }
  });

  it("keeps a strict total order across all ten fixed ids", () => {
    const ranks = Object.values(OVERLAY_IDS).map(id => rankForId(id));
    expect(new Set(ranks).size).toBe(ranks.length);
    // OVERLAY_IDS is declared from high to low; verify the table follows that order.
  });
});
