// test/js/control/LayerControl/ui/style/dimensionRegistration - the registration table
// guard: the registry is populated from one table, in panel order, once.
import { initFixture } from "../fixture.js";
import { beforeEach, describe, expect, it } from "vitest";
import { DIM, DIMENSION_REGISTRY } from "#core/layer/index.js";
import { STYLE_DIM_TABLE } from "#control/LayerControl/ui/style/dimTable.js";
import { OPACITY_DIMENSION } from "#control/LayerControl/ui/style/opacity.js";
import {
  getDimension,
  listDimensions,
  registerDimension,
} from "#control/LayerControl/ui/style/registry.js";

beforeEach(() => {
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
});

describe("central descriptor table", () => {
  it("covers exactly the style table's keys", () => {
    // The record is total over StyleDimKey at compile time; this runtime pin
    // keeps the registered set visibly equal to the table so a table edit that
    // compiles still shows its coverage here.
    expect(
      listDimensions()
        .map(dim => dim.key)
        .sort(),
    ).toEqual(STYLE_DIM_TABLE.map(spec => spec.key).sort());
  });

  it("registers every style dimension once, in the #458 panel order", () => {
    // Literal order, not the table's: registration follows STYLE_DIM_TABLE,
    // so comparing against it would be a tautology. This list is the panel
    // contract; reordering the table must be a deliberate edit here too.
    expect(listDimensions().map(dim => dim.key)).toEqual([
      "icon",
      "iconColor",
      "markerColor",
      "fill",
      "size",
      "border",
      "opacity",
      "zoomRange",
      "label",
    ]);
  });

  it("registers the module constants themselves (no copies)", () => {
    // The dimension modules export the descriptors the registry holds; a
    // registering copy would make the module constant and the registry answer
    // different objects to the same question.
    expect(getDimension(DIM.OPACITY)).toBe(OPACITY_DIMENSION);
  });

  it("a second registration of the same key throws", () => {
    expect(() => registerDimension(OPACITY_DIMENSION)).toThrow(/already registered/);
    // The failed registration left the registry as it was.
    expect(getDimension(DIM.OPACITY)).toBe(OPACITY_DIMENSION);
  });

  // ── snapshot faces ───────────────────────────────────────────────────────
  // The style snapshot used to be a SNAPSHOT_READERS table next to this
  // registration table. A dimension now carries its own snapshot face, so the
  // old source-scan guard is asserted through the real registry instead.

  type FaceLookup = (key: string) => { snapshot?: unknown } | undefined;

  const layerDimKeys = (): string[] =>
    // dimTable.ts:76 PANEL_ROLE.LAYER. The vocabulary is not exported: no
    // production consumer outside dimTable.ts reads it, so a test-only export
    // would widen the public face for no runtime owner.
    STYLE_DIM_TABLE.filter(spec => spec.role === "layer").map(spec => spec.key);

  /** The keys whose descriptor has no snapshot face - the one predicate both
   *  the real assertion and the injected RED use. */
  const missingFaces = (
    keys: readonly string[],
    lookup: FaceLookup = getDimension,
  ): string[] => keys.filter(key => typeof lookup(key)?.snapshot !== "function");

  /** The two tables must name the same snapshot dimensions. Pure, so the
   *  injected RED can prove the equality fails when one row changes. */
  const snapshotKeyProblems = (
    coreKeys: readonly string[],
    panelKeys: readonly string[],
  ): string[] => {
    const problems: string[] = [];
    // Anti-empty: a scan that finds nothing must not pass by matching nothing.
    if (coreKeys.length === 0) problems.push("core snapshot table is empty");
    const core = [...coreKeys].sort();
    const panel = [...panelKeys].sort();
    if (core.join() !== panel.join()) {
      problems.push(`core ${core.join()} != panel ${panel.join()}`);
    }
    return problems;
  };

  it("the core table and the panel table name the same snapshot dimensions", () => {
    // The core dimension table is the policy source: `snapshot: true` says
    // this dimension must project onto the host-facing LayerStyleSnapshot.
    const coreKeys = DIMENSION_REGISTRY.filter(
      d => "snapshot" in d && d.snapshot === true,
    ).map(d => d.key);
    // Anti-empty: a scan that finds nothing must not pass by matching nothing.
    expect(coreKeys.length).toBeGreaterThanOrEqual(8);
    expect(snapshotKeyProblems(coreKeys, layerDimKeys())).toEqual([]);
  });

  it("turns RED when the core and panel snapshot sets differ", () => {
    // One row changed is enough: the comparator reports the mismatch instead
    // of passing on the shared prefix.
    expect(snapshotKeyProblems(["opacity", "fill"], ["opacity"])).toEqual([
      expect.stringContaining("!= "),
    ]);
    // The anti-empty arm is a separate rule, not implied by the set equality.
    expect(snapshotKeyProblems([], [])).toEqual(["core snapshot table is empty"]);
  });

  it("every snapshot dimension is registered with its own reader", () => {
    expect(missingFaces(layerDimKeys())).toEqual([]);
  });

  it("turns RED when a snapshot face is missing", () => {
    // Teeth: the same predicate reports a descriptor without the face and a
    // key with no descriptor at all, instead of silently skipping either.
    expect(missingFaces(["opacity"], () => ({ snapshot: () => undefined }))).toEqual(
      [],
    );
    expect(missingFaces(["opacity"], () => ({}))).toEqual(["opacity"]);
    expect(missingFaces(["opacity"], () => undefined)).toEqual(["opacity"]);
  });

  it("every snapshot face answers undefined for a layer the registry does not hold", () => {
    // The fallback arms (no value, rejected gate) are the honest-degradation
    // contract: a face must not invent a slice for a layer it cannot read.
    const { ui } = initFixture();
    for (const key of layerDimKeys()) {
      const face = getDimension(key)?.snapshot;
      expect(typeof face, key).toBe("function");
      // size's value falls back to CONST.SIZE.DEFAULT, so its number arm is
      // the only reachable one; every other face reports nothing for a layer
      // it cannot read.
      if (key === DIM.SIZE) continue;
      expect(face!(ui, "ghost-layer", undefined), key).toBeUndefined();
    }
  });
});
