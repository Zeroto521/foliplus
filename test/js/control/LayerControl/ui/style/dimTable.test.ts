// dimTable — single-source structural table guard.
//
// The table is the one place that says "what style dimensions exist, in
// which panel role, read from which capability slot". These tests lock it
// against the two other consumers that used to hand-copy the same facts:
// the registry display orders and the delegated drawer's row list.
import { describe, expect, it } from "vitest";
import { DIM, DIMENSION_REGISTRY } from "#core/layer/index.js";
import { DELEGATED_DIM_ORDER as REGISTRY_DELEGATED } from "#control/LayerControl/ui/style/delegated.js";
import {
  DELEGATED_DIM_ORDER,
  EMPTY_DIMS,
  STYLE_DIM_TABLE,
  dimsInRole,
  projectDims,
} from "#control/LayerControl/ui/style/dimTable.js";
import { DIM_ORDER, LABEL_DIM_ORDER } from "#control/LayerControl/ui/style/registry.js";

/** The #458 panel order is a UX contract, pinned as a literal. `dimsInRole`
 *  and the registry's `DIM_ORDER` / `LABEL_DIM_ORDER` are all projections of
 *  `STYLE_DIM_TABLE`, so comparing them to each other is a tautology that
 *  stays green on a row swap: every one of them is compared against this one
 *  independent array instead. */
const LAYER_ORDER = [
  DIM.ICON,
  DIM.ICON_COLOR,
  DIM.MARKER_COLOR,
  DIM.FILL,
  DIM.SIZE,
  DIM.BORDER,
  DIM.OPACITY,
  DIM.ZOOM_RANGE,
] as const;

const LABEL_ORDER = [DIM.LABEL] as const;

describe("STYLE_DIM_TABLE structural facts", () => {
  it("lists exactly the nine built-in style dims, once each", () => {
    expect(STYLE_DIM_TABLE.length).toBe(9);
    const keys = STYLE_DIM_TABLE.map(d => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("covers the known dim vocabulary (no key drift)", () => {
    const keys = STYLE_DIM_TABLE.map(d => d.key).sort();
    expect(keys).toEqual(
      [
        DIM.BORDER,
        DIM.FILL,
        DIM.ICON,
        DIM.ICON_COLOR,
        DIM.LABEL,
        DIM.MARKER_COLOR,
        DIM.OPACITY,
        DIM.SIZE,
        DIM.ZOOM_RANGE,
      ].sort(),
    );
  });

  it("every capSlot is a real LayerCapabilities key (compile-time + runtime)", () => {
    // The capSlot string must be a property on LayerCapabilities; the type
    // is keyof LayerCapabilities, but a runtime guard catches a table row
    // whose slot got renamed in the interface without the table following.
    const knownSlots = new Set([
      "fill",
      "stroke",
      "size",
      "icon",
      "iconColor",
      "markerColor",
      "opacity",
      "zoomRange",
      "visibility",
      "label",
      "isRelocatable",
      "hasBounds",
    ]);
    for (const spec of STYLE_DIM_TABLE) {
      expect(knownSlots.has(spec.capSlot), `unknown capSlot "${spec.capSlot}"`).toBe(
        true,
      );
    }
  });

  it("registry display orders match the literal panel order", () => {
    // DIM_ORDER / LABEL_DIM_ORDER are projections of this same table too:
    // comparing them to dimsInRole is a tautology that stays green on a row
    // swap, so pin the registry re-exports to the same literal.
    expect(DIM_ORDER).toEqual(LAYER_ORDER);
    expect(LABEL_DIM_ORDER).toEqual(LABEL_ORDER);
  });

  it("keeps the #458 panel order literally (order is a UX contract)", () => {
    // DIM_ORDER is derived from this table, so without a literal pin a row
    // swap in PANEL_FACT silently reorders the panel and every derived
    // comparison stays green (verified: swapping icon/iconColor rows leaves
    // the whole style suite green before this pin existed).
    expect(dimsInRole("layer")).toEqual(LAYER_ORDER);
    expect(dimsInRole("label")).toEqual(LABEL_ORDER);
  });

  it("delegated drawer order matches the table's LayerControl-owned rows", () => {
    // Handwritten contract: the table's own projection would stay green
    // through a `isDelegatedOwned` flip, so the expected rows are spelled out.
    const layerControlOwned = [DIM.OPACITY, DIM.ZOOM_RANGE];
    expect(DELEGATED_DIM_ORDER).toEqual(layerControlOwned);
    expect(REGISTRY_DELEGATED).toEqual(layerControlOwned);
  });

  it("the delegated drawer keeps only opacity and zoomRange today", () => {
    // Pins the current delegation contract: the six component-write dims
    // (fill/border/size/icon/iconColor/markerColor) are excluded; only the
    // LayerControl-owned opacity and zoomRange ride the delegated sweep.
    expect(DELEGATED_DIM_ORDER).toEqual([DIM.OPACITY, DIM.ZOOM_RANGE]);
  });
});

describe("projectDims against a partial capability record", () => {
  const specOf = (key: string) => STYLE_DIM_TABLE.find(d => d.key === key)!;

  it("an undeclared not-none dim reads enabled (said nothing is not said none)", () => {
    // The old hand-written gates compared against CAP_TIER.NONE, so a record
    // that omitted the slot read as enabled. A surface declaring only the slots
    // it owns must keep that answer.
    expect(projectDims({})[DIM.OPACITY]).toBe(true);
    expect(projectDims({})[DIM.LABEL]).toBe(true);
    expect(projectDims({})[DIM.ZOOM_RANGE]).toBe(true);
  });

  it("an undeclared native dim reads disabled (no write carrier declared)", () => {
    for (const key of [DIM.FILL, DIM.BORDER, DIM.SIZE, DIM.ICON]) {
      expect(projectDims({})[specOf(key).key as keyof typeof EMPTY_DIMS]).toBe(false);
    }
  });

  it("EMPTY_DIMS answers the missing-layer short circuit, and stays all false", () => {
    // The empty-record projection reads the not-none dims as enabled, so the
    // missing-layer branch must not go through it — it returns the derived
    // all-false record instead.
    for (const spec of STYLE_DIM_TABLE) {
      expect(EMPTY_DIMS[spec.key as keyof typeof EMPTY_DIMS]).toBe(false);
    }
  });
});

describe("the capability slot comes from the core table", () => {
  it("equals the core row's capability for every style dim", () => {
    for (const spec of STYLE_DIM_TABLE) {
      const row = DIMENSION_REGISTRY.find(candidate => candidate.key === spec.key);
      expect(spec.capSlot, spec.key).toBe(row?.capability);
    }
  });

  it("keeps the literal slots the panel reads today (change core -> RED here)", () => {
    // Literal anchors, not a re-derivation: a core capability edit must show up
    // as a failing pin, which is what proves the panel follows the core value.
    expect(STYLE_DIM_TABLE.find(d => d.key === DIM.BORDER)?.capSlot).toBe("stroke");
    expect(STYLE_DIM_TABLE.find(d => d.key === DIM.FILL)?.capSlot).toBe("fill");
    expect(STYLE_DIM_TABLE.find(d => d.key === DIM.OPACITY)?.capSlot).toBe("opacity");
  });
});

describe("the style table is a projection of the core dimension table", () => {
  it("covers every core dimension except the two non-style ones", () => {
    // The style table is projected from the core dimension table, so its keys
    // must be core keys and the only core dimensions without a style row are
    // the two that own intent keys but no panel row.
    const core = DIMENSION_REGISTRY.map(d => d.key);
    const style = STYLE_DIM_TABLE.map(d => d.key);
    for (const key of style) expect(core).toContain(key);
    expect(core.filter(key => !style.includes(key)).sort()).toEqual([
      "isVisible",
      "name",
    ]);
  });
});
