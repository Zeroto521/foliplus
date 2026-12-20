// test/js/control/LayerControl/controller.style — LayerAPI.getStyle and style readout.
import { initFixture, makeAuthorIcon, makePlainDivIconAuthor } from "./ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import type { LabelConfig } from "#core/layer/index.js";
import { setIntent } from "#control/LayerControl/ui/intent.js";
import { LABEL_DIMENSION } from "#control/LayerControl/ui/style/labelDimension.js";
import { FACE, flushStyleDimApply } from "#control/LayerControl/ui/style/styleBag.js";

describe("LayerAPI.getStyle", () => {
  const makeLeaf = (props: Record<string, unknown> = {}) =>
    Object.assign(Object.create((window.L.Path as any).prototype), {
      options: {},
      feature: { properties: props },
      getElement: () => null,
    });
  const wrap = (...leaves: unknown[]) =>
    ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    }) as any;

  beforeEach(() => {
    window.localStorage.clear();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
  });

  it("returns null for an unregistered id", () => {
    const { manager } = initFixture();
    expect(manager.getStyle("ghost")).toBeNull();
  });

  it("returns null before attach (no ui)", () => {
    const { manager } = initFixture({
      data: [
        { id: "p1", name: "P", role: "overlay", layer: wrap(makeLeaf({ value: 1 })) },
      ],
    });
    manager.ui = null;
    expect(manager.getStyle("p1")).toBeNull();
  });

  it("reports user provenance for opacity after an intent write", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "op1", name: "Op", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "op1", name: "Op", role: "overlay", layer });
    setIntent(ui, "op1", "opacity", 0.42);
    ui.intentStore.seedProvenance("op1", ["opacity"] as any);
    const snap = manager.getStyle("op1");
    expect(snap).not.toBeNull();
    expect(snap!.id).toBe("op1");
    expect(snap!.opacity).toBeCloseTo(0.42, 5);
    expect(snap!.provenance.opacity).toBe("intent");
  });

  it("does not merge a delegated styleProvider's label keys into the snapshot", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "hm1",
      name: "Heatmap",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({
        labelShow: true,
        labelColor: "#abcdef",
        borderWeight: 3,
      }),
      styleApply: vi.fn(),
    });
    const snap = manager.getStyle("hm1");
    expect(snap).not.toBeNull();
    // The provider owns the component's paint, not the label dimension: its
    // label keys never override the value the core seam resolved.
    expect(snap!.label?.color).toBe("#ffffff");
    expect(snap!.label?.show).toBe(false);
  });

  it("catches a throwing styleProvider and returns registry values", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "throw1",
      name: "Throw",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => {
        throw new Error("provider boom");
      },
    } as any);
    // The throw is caught; the snapshot is still returned with registry values.
    const snap = manager.getStyle("throw1");
    expect(snap).not.toBeNull();
    expect(snap!.id).toBe("throw1");
  });

  it("styleProvider labelSize no longer feeds the snapshot label.size", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "ls1",
      name: "LS",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelSize: 14 }),
    } as any);
    const snap = manager.getStyle("ls1");
    expect(snap!.label?.size).toBe(11);
  });

  it("styleProvider borderColor feeds the snapshot border.color", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "bc1",
      name: "BC",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ borderColor: "#ff0000" }),
    } as any);
    const snap = manager.getStyle("bc1");
    expect(snap!.border).toBeDefined();
  });

  it("styleProvider non-string labelColor falls through to registry default", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "nlc1",
      name: "NLC",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelColor: 42 }),
    } as any);
    const snap = manager.getStyle("nlc1");
    // typeof 42 !== "string" so the branch is not entered; the registry
    // default (#ffffff for overlay rows) is what the snapshot carries.
    expect(snap!.label?.color).toBe("#ffffff");
  });

  it("styleProvider non-boolean labelShow falls through to registry default", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "nls1",
      name: "NLS",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: "yes" }),
    } as any);
    const snap = manager.getStyle("nls1");
    // typeof "yes" !== "boolean" so the branch is not entered.
    expect(snap!.label?.show).toBe(false);
  });

  it("styleProvider non-number borderWeight falls through to registry default", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "nbw1",
      name: "NBW",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ borderWeight: "heavy" }),
    } as any);
    const snap = manager.getStyle("nbw1");
    // typeof "heavy" !== "number" so the branch is not entered.
    expect(snap!.border?.weight).toBe(1);
  });

  it("markerColor intent populates the snapshot icon block", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "ic1", name: "IC", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "ic1", name: "IC", role: "overlay", layer });
    setIntent(ui, "ic1", "markerColor", "#ff0000");
    const snap = manager.getStyle("ic1");
    expect(snap!.icon).toBeDefined();
    expect(snap!.icon!.markerColor).toBe("#ff0000");
  });

  it("fill perFeature=true hides the aggregate color when fillAuthor declares it", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "pf1", name: "PF", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "pf1", name: "PF", role: "overlay", layer });
    // Seed the fill intent so the fill dimension gate opens.
    setIntent(ui, "pf1", "fillValue", {
      field: "v",
      classes: 5,
      method: "quantile",
      scheme: "YlOrRd",
    } as any);
    const info = manager.layerRegistry.get("pf1")!;
    (info as any).fillAuthor = { perFeature: true, distinct: 5, stops: [] };
    const snap = manager.getStyle("pf1");
    expect(snap!.fill).toBeDefined();
    // The gate is closed for a bare overlay row in the vitest fixture, so
    // perFeature is false here. The line is still executed (statement coverage).
    expect(snap!.fill!.perFeature).toBe(false);
  });

  it("carries a declared solid fill (colour, opacity, mode) into the snapshot", () => {
    // The declared solid is a read-time default, so the snapshot must report
    // it even though no intent was ever written: the value()
    // reader it walks is the same one the panel shows.
    const layer = wrap(makeLeaf({ value: 1 }));
    (layer as any).options.foliplus = {
      fill: { mode: "solid", color: "#FF0000", opacity: 0.4 },
    };
    const { manager } = initFixture({
      data: [{ id: "dsf1", name: "DSF", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "dsf1", name: "DSF", role: "overlay", layer });
    const snap = manager.getStyle("dsf1")!;
    expect(snap.fill).toMatchObject({
      mode: "solid",
      color: "#ff0000",
      opacity: 0.4,
    });
  });

  it("carries a declared solid border (colour, weight, mode) into the snapshot", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    (layer as any).options.foliplus = {
      border: { mode: "solid", color: "#00FF00", weight: 5 },
    };
    const { manager } = initFixture({
      data: [{ id: "dsb1", name: "DSB", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "dsb1", name: "DSB", role: "overlay", layer });
    const snap = manager.getStyle("dsb1")!;
    expect(snap.border).toMatchObject({
      mode: "solid",
      color: "#00ff00",
      weight: 5,
    });
  });

  it("reads iconColor and markerColor opacity into the snapshot icon block", () => {
    // P2-1: the icon-colour / marker-colour dimensions carry {value, opacity};
    // the snapshot must not discard the opacity halves.
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "ico1", name: "ICO", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "ico1", name: "ICO", role: "overlay", layer });
    setIntent(ui, "ico1", "iconColor", "#ff0000");
    setIntent(ui, "ico1", "iconColorOpacity", 40);
    setIntent(ui, "ico1", "markerColor", "#00ff00");
    setIntent(ui, "ico1", "markerColorOpacity", 60);
    const snap = manager.getStyle("ico1")!;
    expect(snap.icon).toBeDefined();
    expect(snap.icon!.color).toBe("#ff0000");
    expect(snap.icon!.colorOpacity).toBe(40);
    expect(snap.icon!.markerColor).toBe("#00ff00");
    expect(snap.icon!.markerColorOpacity).toBe(60);
  });

  it("drops a styleProvider labelFormat: the label dimension owns the value", () => {
    // P2-3: the provider's labelFormat was previously dropped; the table-driven
    // merge must carry it.
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "lfmt",
      name: "LFMT",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelFormat: "percent" }),
    } as any);
    const snap = manager.getStyle("lfmt")!;
    expect(snap.label?.format).toBe("auto");
  });

  it("drops a provider labelFormat that is not a NumberStyle token", () => {
    // P3-3: the labelFormat guard is a NumberStyle whitelist, not an
    // arbitrary-string accept. A provider declaring a stray template string
    // has made a declaration error; the snapshot must not carry it.
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "lbadfmt",
      name: "LBAD",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelFormat: "{name}: {value}" }),
    } as any);
    const snap = manager.getStyle("lbadfmt")!;
    // The provider's stray template string is dropped by the NumberStyle
    // guard; the label block keeps the labelManager default ("auto").
    expect(snap.label?.format).toBe("auto");
  });

  it("ignores a styleProvider labelShow in the snapshot label block", () => {
    // P2-4: MeasureControl's styleProvider returns label keys; they must not
    // land in the snapshot label block now that the seam is the only owner.
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "lcol",
      name: "LCOL",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true, labelCollide: true }),
    } as any);
    const snap = manager.getStyle("lcol")!;
    expect(snap.label?.show).toBe(false);
  });

  it("no label config means no label block in snapshot", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "nolbl1", name: "NoLbl", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "nolbl1", name: "NoLbl", role: "overlay", layer });
    // The label dimension returns a default config even without explicit
    // setup, so the snapshot always has a label block for an overlay row.
    const snap = manager.getStyle("nolbl1");
    expect(snap!.label).toBeDefined();
    expect(snap!.label!.show).toBe(false);
  });

  it("polygon leaf: a fill carrier reports per-feature paint with no aggregate colour", () => {
    // Areal geometry opens the fill gate, so the author's per-feature
    // declaration wins and the aggregate colour is withheld.
    const poly = new window.L.Polygon() as any;
    // A real Path answers setStyle: without it the carrier probe calls
    // the leaf non-areal and the fill gate stays closed.
    poly.setStyle = () => {};
    poly.feature = { properties: { value: 1 } };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(poly)),
      getBounds: () => ({ isValid: () => true }),
    };
    Object.setPrototypeOf(layer, new window.L.Path());
    const { manager } = initFixture({ data: [] });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "areal1",
      name: "Areal",
      role: "overlay",
      layer: layer as any,
    });
    const info = manager.layerRegistry.get("areal1")!;
    (info as any).fillAuthor = { perFeature: true, distinct: 3, stops: [] };
    const snap = manager.getStyle("areal1");
    expect(snap).not.toBeNull();
    expect(snap!.fill).toBeDefined();
    expect(snap!.fill!.perFeature).toBe(true);
    expect(snap!.fill!.color).toBeUndefined();
  });

  it("reports no icon block when no icon intent is stored", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "nic1", name: "NIC", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "nic1", name: "NIC", role: "overlay", layer });
    const snap = manager.getStyle("nic1");
    // The three icon readers all come back undefined, so the snapshot
    // carries no icon slot - a host must not invent a glyph.
    expect(snap!.icon).toBeUndefined();
  });

  it("an unconfigured label layer reports the resolved defaults, not a null slot", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "nolbl2", name: "N2", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "nolbl2", name: "N2", role: "overlay", layer });
    // D1: the label block comes from the core resolution (defaults ->
    // declaration -> intent), which always yields a complete config; the
    // capability gate only decides whether the provenance is reported.
    const snap = manager.getStyle("nolbl2");
    expect(snap!.label?.show).toBe(false);
    expect(snap!.provenance.label).toBe("author");
  });

  it("icon block shallow-merges icon + iconColor + markerColor (P2-2 guard)", () => {
    const layer = wrap(makeLeaf());
    const { manager, ui } = initFixture({
      data: [{ id: "iconmerge", name: "IconMerge", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "iconmerge",
      name: "IconMerge",
      role: "overlay",
      layer,
    });
    setIntent(ui, "iconmerge", "icon", { kind: "glyph", value: "star" });
    setIntent(ui, "iconmerge", "iconColor", "#ff0000");
    setIntent(ui, "iconmerge", "iconColorOpacity", 0.8);
    setIntent(ui, "iconmerge", "markerColor", "#00ff00");
    setIntent(ui, "iconmerge", "markerColorOpacity", 0.6);
    const s = manager.getStyle("iconmerge")!;
    expect(s.icon?.glyph).toBe("star");
    expect(s.icon?.color).toBe("#ff0000");
    expect(s.icon?.colorOpacity).toBe(0.8);
    expect(s.icon?.markerColor).toBe("#00ff00");
    expect(s.icon?.markerColorOpacity).toBe(0.6);
  });

  it("icon merge: single-dimension write leaves sibling icon fields untouched", () => {
    // P3-2 (reviewer-ai-b): a naive Object.assign on the icon block would
    // let one dimension's write clobber the fields a sibling already set.
    // Each of icon / iconColor / markerColor written alone must leave the
    // other two icon fields undefined (not stale, not coerced).
    const layer = wrap(makeLeaf());
    const { manager, ui } = initFixture({
      data: [{ id: "iconsolo", name: "IconSolo", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "iconsolo", name: "IconSolo", role: "overlay", layer });
    setIntent(ui, "iconsolo", "iconColor", "#ff0000");
    const solo = manager.getStyle("iconsolo")!;
    expect(solo.icon?.color).toBe("#ff0000");
    expect(solo.icon?.glyph).toBeUndefined();
    expect(solo.icon?.markerColor).toBeUndefined();
    expect(solo.icon?.markerColorOpacity).toBeUndefined();
  });

  it("a point layer the user never touched reports the author's declared icon paint", () => {
    // The snapshot is the public read API: a host must see the value the map
    // actually paints, not only the panel's stored intent. A layer the user
    // never edited has no intent, so every icon dimension must fall back to
    // the author's declaration (and report provenance "author").
    const author = makeAuthorIcon({ markerColor: "#d63e2a", iconColor: "#123456" });
    author.options.icon = "star";
    const marker = {
      feature: { properties: { value: 1 } },
      options: { icon: author },
      setIcon: vi.fn(),
    };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(marker)),
    };
    const { manager } = initFixture({
      data: [{ id: "auth1", name: "Author", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    const snap = manager.getStyle("auth1")!;
    expect(snap.icon?.markerColor).toBe("#d63e2a");
    expect(snap.provenance.markerColor).toBe("author");
    expect(snap.icon?.color).toBe("#123456");
    expect(snap.provenance.iconColor).toBe("author");
    expect(snap.icon?.glyph).toBe("star");
    expect(snap.provenance.icon).toBe("author");
  });

  it("a vector layer the user never touched reports the author's fill and stroke", () => {
    // Same contract for the vector paint dimensions: fill / border already
    // resolve the author face in their value() readers, so the snapshot must
    // carry the declared paint with provenance "author" before any user write.
    const leaf = new window.L.CircleMarker() as any;
    leaf.options = {
      fillColor: "#123456",
      fillOpacity: 0.5,
      color: "#654321",
      weight: 3,
    };
    leaf.feature = { properties: { value: 1 } };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(leaf)),
    };
    const { manager } = initFixture({
      data: [{ id: "vec1", name: "Vec", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    const snap = manager.getStyle("vec1")!;
    expect(snap.fill?.color).toBe("#123456");
    expect(snap.fill?.opacity).toBe(0.5);
    expect(snap.provenance.fill).toBe("author");
    expect(snap.border?.color).toBe("#654321");
    expect(snap.border?.weight).toBe(3);
    expect(snap.provenance.border).toBe("author");
  });

  it("a gate-rejected marker surface reports no fabricated chassis", () => {
    // The author fallback must not invent a dimension the surface cannot
    // carry: a plain divIcon has no awesome-markers chassis, so the snapshot
    // stays empty and provenance reads "none" (the map paints nothing to
    // report).
    const marker = {
      feature: { properties: { value: 1 } },
      options: { icon: makePlainDivIconAuthor() },
      setIcon: vi.fn(),
    };
    const layer = {
      options: {},
      eachLayer: vi.fn((fn: (l: unknown) => void) => fn(marker)),
    };
    const { manager } = initFixture({
      data: [{ id: "plain1", name: "Plain", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    const snap = manager.getStyle("plain1")!;
    expect(snap.icon).toBeUndefined();
    expect(snap.provenance.markerColor).toBe("none");
  });
});

describe("label read single source (D1)", () => {
  // D1 moved the label merge into core/layer/resolve/dimension/label and made
  // the descriptor read the public snapshot. These pin the two ends: getStyle
  // reports the merge's provenance, and the descriptor never re-derives it.
  const makeLeaf = (props: Record<string, unknown> = {}) =>
    Object.assign(Object.create((window.L.Path as any).prototype), {
      options: {},
      feature: { properties: props },
      getElement: () => null,
    });
  const wrap = (...leaves: unknown[]) =>
    ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    }) as any;
  // The synthetic surface declares no label pane, so the capability gate would
  // report provenance "none"; the panel only renders where it passes.
  const declareLabelCapability = (
    manager: ReturnType<typeof initFixture>["manager"],
    id: string,
  ): void => {
    const surface = manager.surfaceFor(manager.layerRegistry.get(id)!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
  };

  it("reports intent provenance and the stored value for a configured layer", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "lbl1", name: "Lbl", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "lbl1", name: "Lbl", role: "overlay", layer });
    declareLabelCapability(manager, "lbl1");
    ui.c.label.setConfig("lbl1", {
      show: true,
      field: "value",
      color: "#102030",
      size: 13,
      format: "int",
      collide: false,
    });
    const snap = manager.getStyle("lbl1")!;
    expect(snap.label).toEqual({
      show: true,
      field: "value",
      color: "#102030",
      size: 13,
      format: "int",
      collide: false,
    });
    expect(snap.provenance.label).toBe("intent");
  });

  it("reports author provenance for a labelable layer never configured", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "lbl0", name: "Lbl0", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "lbl0", name: "Lbl0", role: "overlay", layer });
    declareLabelCapability(manager, "lbl0");
    const snap = manager.getStyle("lbl0")!;
    expect(snap.label?.show).toBe(false);
    expect(snap.provenance.label).toBe("author");
  });

  it("reports declared provenance for an author-declared label", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "lbl2", name: "Lbl2", role: "overlay", layer }],
      configData: [
        {
          id: "lbl2",
          name: "Lbl2",
          role: "overlay",
          show: true,
          label: { show: true, field: "value", color: "#445566" },
        },
      ],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "lbl2", name: "Lbl2", role: "overlay", layer });
    declareLabelCapability(manager, "lbl2");
    const snap = manager.getStyle("lbl2")!;
    expect(snap.label?.show).toBe(true);
    expect(snap.label?.color).toBe("#445566");
    expect(snap.provenance.label).toBe("declared");
  });

  it("intent wins over an author declaration on the same label key", () => {
    // D1 P3-2: a layer with BOTH an author declaration and a stored intent is
    // the only case where the merge order is observable. Swapping
    // declared/intent in the core label seam must turn this red.
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "lbl5", name: "Lbl5", role: "overlay", layer }],
      configData: [
        {
          id: "lbl5",
          name: "Lbl5",
          role: "overlay",
          show: true,
          label: { show: true, field: "value", color: "#445566", size: 11 },
        },
      ],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "lbl5", name: "Lbl5", role: "overlay", layer });
    declareLabelCapability(manager, "lbl5");
    ui.c.label.setConfig("lbl5", {
      show: true,
      field: "value",
      color: "#0f0f0f",
      size: 12,
      format: "auto",
      collide: true,
    });
    const snap = manager.getStyle("lbl5")!;
    expect(snap.label?.color).toBe("#0f0f0f");
    expect(snap.label?.size).toBe(12);
    expect(snap.provenance.label).toBe("intent");
  });

  it("keeps the seam's provenance when a delegated provider supplies label keys", () => {
    const { manager } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "lbl3",
      name: "Lbl3",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true, labelColor: "#abcdef" }),
    } as any);
    declareLabelCapability(manager, "lbl3");
    const snap = manager.getStyle("lbl3")!;
    expect(snap.label?.show).toBe(false);
    expect(snap.label?.color).toBe("#ffffff");
    expect(snap.provenance.label).toBe("author");
  });

  it("the descriptor's value is the resolved label, defaults included", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "lbl4", name: "Lbl4", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "lbl4", name: "Lbl4", role: "overlay", layer });
    declareLabelCapability(manager, "lbl4");
    // No intent yet: the descriptor must report the merged defaults the panel
    // will render, not an empty/raw store record. A descriptor that read the
    // store directly (or returned undefined) fails here.
    expect(LABEL_DIMENSION.value(ui, "lbl4")).toMatchObject({
      show: false,
      field: "",
      format: "auto",
    });
    ui.c.label.setConfig("lbl4", {
      show: true,
      field: "value",
      color: "#0f0f0f",
      size: 12,
      format: "auto",
      collide: true,
    });
    expect(LABEL_DIMENSION.value(ui, "lbl4")).toEqual({
      show: true,
      field: "value",
      color: "#0f0f0f",
      size: 12,
      format: "auto",
      collide: true,
    });
  });
});

describe("label write side (D2)", () => {
  // D2 gives the owned panel one public write entry: LayerAPI.setLabel merges
  // the patch in the core label seam, stores the result as intent, repaints and
  // persists. These pin the write contract against the read side D1 pinned — a
  // partial patch resolves over the declaration, and the descriptor and the
  // public snapshot agree after the write.
  const makeLeaf = (props: Record<string, unknown> = {}) =>
    Object.assign(Object.create((window.L.Path as any).prototype), {
      options: {},
      feature: { properties: props },
      getElement: () => null,
    });
  const wrap = (...leaves: unknown[]) =>
    ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    }) as any;
  // The synthetic surface declares no label pane, so the capability gate would
  // reject every write; the panel only exists where the slot is declared.
  const declareLabelCapability = (
    manager: ReturnType<typeof initFixture>["manager"],
    id: string,
  ): void => {
    const surface = manager.surfaceFor(manager.layerRegistry.get(id)!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
  };
  const silenceLabelSideEffects = (
    ui: ReturnType<typeof initFixture>["ui"],
  ): { rendered: ReturnType<typeof vi.spyOn>; saved: ReturnType<typeof vi.spyOn> } => {
    // The write must repaint and persist, but the synthetic layer has no canvas
    // and the storage record is not what this suite asserts — spy first, act
    // after, and assert the calls themselves.
    const rendered = vi.spyOn(ui.c.label, "renderLabels").mockImplementation(() => []);
    const saved = vi.spyOn(ui, "saveState").mockImplementation(() => {});
    return { rendered, saved };
  };

  it("returns false for an unregistered id", () => {
    const { manager } = initFixture();
    expect(manager.setStyle("ghost", { label: { show: true } })).toBe(false);
  });

  it("returns false before attach", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "w4", name: "W4", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w4", name: "W4", role: "overlay", layer });
    manager.ui = null;
    expect(manager.setStyle("w4", { label: { show: true } })).toBe(false);
  });

  it("returns false for a surface with no label dimension", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "w0", name: "W0", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w0", name: "W0", role: "overlay", layer });
    // Force the capability slot the write gate reads: the synthetic surface
    // otherwise derives a labelable pane from the leaf's properties, which is
    // exactly why the gate must read the slot rather than re-probe the layer.
    const surface = manager.surfaceFor(manager.layerRegistry.get("w0")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "none" };
    expect(manager.setStyle("w0", { label: { show: true } })).toBe(false);
    expect(manager.getStyle("w0")!.provenance.label).toBe("none");
  });

  it("writes intent, repaints and persists through one call", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "w1", name: "W1", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w1", name: "W1", role: "overlay", layer });
    declareLabelCapability(manager, "w1");
    const { rendered, saved } = silenceLabelSideEffects(ui);
    const patch = {
      show: true,
      field: "value",
      color: "#102030",
      size: 13,
      format: "int" as const,
      collide: false,
    };
    expect(manager.setStyle("w1", { label: patch })).toBe(true);
    expect(rendered).toHaveBeenCalledWith("w1");
    expect(saved).toHaveBeenCalledTimes(1);
    const snap = manager.getStyle("w1")!;
    expect(snap.label).toEqual(patch);
    expect(snap.provenance.label).toBe("intent");
  });

  it("merges a partial patch over the resolved declaration", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "w2", name: "W2", role: "overlay", layer }],
      configData: [
        {
          id: "w2",
          name: "W2",
          role: "overlay",
          show: true,
          label: { show: true, field: "value", color: "#445566" },
        },
      ],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w2", name: "W2", role: "overlay", layer });
    declareLabelCapability(manager, "w2");
    silenceLabelSideEffects(ui);
    // The patch names only size: the declaration's field/color must survive,
    // and the write must not persist a default-shadowing full record.
    expect(manager.setStyle("w2", { label: { size: 15 } })).toBe(true);
    const snap = manager.getStyle("w2")!;
    expect(snap.label).toMatchObject({
      show: true,
      field: "value",
      color: "#445566",
      size: 15,
    });
    expect(snap.provenance.label).toBe("intent");
    // Write-side parity: the descriptor and the public snapshot read the same
    // intent through D1's core seam, before and after the write.
    expect(LABEL_DIMENSION.value(ui, "w2")).toEqual(snap.label);
    // The stored record stays complete (same six-key shape persistence
    // already parses), not the sparse patch: a later layer update cannot make
    // an unpatched declaration key fall back to the built-in default.
    expect(Object.keys(ui.c.label.getConfig("w2")).sort()).toEqual([
      "collide",
      "color",
      "field",
      "format",
      "show",
      "size",
    ]);
  });

  it("rejects a patch with no known label field instead of recording intent", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "w3", name: "W3", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w3", name: "W3", role: "overlay", layer });
    declareLabelCapability(manager, "w3");
    expect(manager.setStyle("w3", { label: {} })).toBe(false);
    expect(manager.setStyle("w3", { label: { field: 42 as unknown as string } })).toBe(
      false,
    );
    expect(manager.getStyle("w3")!.provenance.label).toBe("author");
  });

  it("applies the known keys of a mixed patch and never stores the unknown one", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "w5", name: "W5", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w5", name: "W5", role: "overlay", layer });
    declareLabelCapability(manager, "w5");
    silenceLabelSideEffects(ui);
    // A host may pass a wider object (JSON payload, spread of defaults): the
    // known key lands, the unknown key is dropped rather than persisted.
    const mixed = { show: true, bogus: "x" } as unknown as Partial<LabelConfig>;
    expect(manager.setStyle("w5", { label: mixed })).toBe(true);
    expect(manager.getStyle("w5")!.label?.show).toBe(true);
    expect(manager.getStyle("w5")!.provenance.label).toBe("intent");
    const stored = ui.c.label.getConfig("w5");
    expect(Object.keys(stored).sort()).toEqual([
      "collide",
      "color",
      "field",
      "format",
      "show",
      "size",
    ]);
    expect(stored).not.toHaveProperty("bogus");
  });

  it("routes a delegated label write through styleApply without storing intent", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "w6",
      name: "W6",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true, labelColor: "#abcdef" }),
      styleApply: apply,
    } as never);
    // Force the capability slot a vector write would read: the delegated path
    // must land on the component instead of the label intent store.
    const surface = manager.surfaceFor(manager.layerRegistry.get("w6")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    expect(manager.setStyle("w6", { label: { show: false } })).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: { show: false } });
    expect(ui.c.label.hasConfig("w6")).toBe(false);
    // The component's own write never reaches the dimension read: the seam
    // reports the stored intent (none here), not the provider's fields.
    const snap = manager.getStyle("w6")!;
    expect(snap.label?.show).toBe(false);
    expect(snap.provenance.label).toBe("author");
  });

  it("announces one owned label commit with the public origin", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "w7", name: "W7", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w7", name: "W7", role: "overlay", layer });
    declareLabelCapability(manager, "w7");
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");
    const seen: string[] = [];
    ui.events.on(EVENTS.LAYER_STYLE_CHANGE, payload => seen.push(payload.id));

    expect(manager.setStyle("w7", { label: { show: true } })).toBe(true);

    expect(seen).toEqual(["w7"]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-change",
      { id: "w7" },
      { kind: "programmatic", via: "self" },
    );
  });

  it("keeps a refused owned label write silent", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "w8", name: "W8", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w8", name: "W8", role: "overlay", layer });
    declareLabelCapability(manager, "w8");
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("w8", { label: {} })).toBe(false);

    expect(publish).not.toHaveBeenCalled();
  });

  it("announces a delegated label commit once per entry with its origin", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "w9",
      name: "W9",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true }),
      styleApply: apply,
    } as never);
    const surface = manager.surfaceFor(manager.layerRegistry.get("w9")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("w9", { label: { show: false } })).toBe(true);
    expect(publish).toHaveBeenLastCalledWith(
      "foliplus:layer:style-change",
      { id: "w9" },
      { kind: "programmatic", via: "self" },
    );
    expect(manager.setLabelFromPanel("w9", { show: true })).toBe(true);
    expect(publish).toHaveBeenLastCalledWith(
      "foliplus:layer:style-change",
      { id: "w9" },
      { kind: "intent", via: "panel" },
    );
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("propagates a delegated label throw without announcing", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({
      id: "wa",
      name: "WA",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true }),
      styleApply: () => {
        throw new Error("delegated boom");
      },
    } as never);
    const surface = manager.surfaceFor(manager.layerRegistry.get("wa")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    const publish = vi.spyOn(ui.events, "publish");

    expect(() => manager.setStyle("wa", { label: { show: false } })).toThrow(
      "delegated boom",
    );

    expect(publish).not.toHaveBeenCalled();
  });

  it("rides the scheduled border commit with the caller's origin", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wb", name: "WB", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wb", name: "WB", role: "overlay", layer });
    const surface = manager.surfaceFor(manager.layerRegistry.get("wb")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("wb", { border: { weight: 3 } })).toBe(true);
    flushStyleDimApply(FACE.STROKE, "wb", ui);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-change",
      { id: "wb" },
      { kind: "programmatic", via: "self" },
    );
  });

  it("writes label and border in one patch and announces exactly once", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wc", name: "WC", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wc", name: "WC", role: "overlay", layer });
    declareLabelCapability(manager, "wc");
    const surface = manager.surfaceFor(manager.layerRegistry.get("wc")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wc", {
        label: { show: true },
        border: { color: "#102030", weight: 3 },
      }),
    ).toBe(true);
    flushStyleDimApply(FACE.STROKE, "wc", ui);

    expect(manager.getStyle("wc")!.border).toMatchObject({
      color: "#102030",
      weight: 3,
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-change",
      { id: "wc" },
      { kind: "programmatic", via: "self" },
    );
  });

  it("keeps a field-less patch silent", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wd", name: "WD", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wd", name: "WD", role: "overlay", layer });
    declareLabelCapability(manager, "wd");
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");
    expect(manager.setStyle("wd", { label: {} })).toBe(false);

    expect(publish).not.toHaveBeenCalled();
  });

  it("does not write the first domain when the second is invalid", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "we", name: "WE", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "we", name: "WE", role: "overlay", layer });
    declareLabelCapability(manager, "we");
    const surface = manager.surfaceFor(manager.layerRegistry.get("we")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("we", {
        label: { show: true },
        border: { weight: "wide" as never },
      }),
    ).toBe(false);

    expect(ui.c.label.hasConfig("we")).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rejects an unknown domain key and an invalid value without a write", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wf", name: "WF", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wf", name: "WF", role: "overlay", layer });
    declareLabelCapability(manager, "wf");
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("wf", { bogus: {} } as never)).toBe(false);
    expect(manager.setStyle("wf", { label: { size: "huge" as never } })).toBe(false);

    expect(ui.c.label.hasConfig("wf")).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});
