// test/js/control/LayerControl/controller.write — LayerApi.setStyle write contract across the style domains.
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { initFixture } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { DIM, type LabelConfig, type LayerStylePatch } from "#core/layer/index.js";
import type { LayerDimension } from "#control/LayerControl/type.js";
import * as dimensionRegistry from "#control/LayerControl/ui/style/dimensionRegistry.js";
import { LABEL_DIMENSION } from "#control/LayerControl/ui/style/labelDimension.js";
import { FACE, flushStyleDimApply } from "#control/LayerControl/ui/style/styleBag.js";

describe("label write side", () => {
  // The owned panel has one public write entry: LayerApi.setLabel merges
  // the patch in the core label seam, stores the result as intent, repaints and
  // persists. These pin the write contract against the read side pinned above — a
  // partial patch resolves over the declaration, and the descriptor and the
  // public snapshot agree after the write.
  const makeLeaf = (props: Record<string, unknown> = {}) =>
    Object.assign(Object.create(window.L.Path.prototype), {
      options: {},
      feature: { properties: props },
      getElement: () => null,
    });
  const wrap = (...leaves: unknown[]): L.Layer =>
    ({
      options: {},
      eachLayer: (cb: (l: unknown) => void) => leaves.forEach(cb),
    }) as L.Layer;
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
    expect(manager.setStyle("ghost", { label: { is_shown: true } })).toBe(false);
  });

  it("returns false before attach", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager } = initFixture({
      data: [{ id: "w4", name: "W4", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "w4", name: "W4", role: "overlay", layer });
    manager.ui = null;
    expect(manager.setStyle("w4", { label: { is_shown: true } })).toBe(false);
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
    expect(manager.setStyle("w0", { label: { is_shown: true } })).toBe(false);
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
      is_shown: true,
      field: "value",
      color: "#102030",
      size: 13,
      format: "int" as const,
      is_collision_avoided: false,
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
          is_shown: true,
          label: { is_shown: true, field: "value", color: "#445566" },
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
      is_shown: true,
      field: "value",
      color: "#445566",
      size: 15,
    });
    expect(snap.provenance.label).toBe("intent");
    // Write-side parity: the descriptor and the public snapshot read the same
    // intent through the core seam, before and after the write.
    expect(LABEL_DIMENSION.value(ui, "w2")).toEqual(snap.label);
    // The stored record stays complete (same six-key shape persistence
    // already parses), not the sparse patch: a later layer update cannot make
    // an unpatched declaration key fall back to the built-in default.
    expect(Object.keys(ui.c.label.getConfig("w2")).sort()).toEqual([
      "color",
      "field",
      "format",
      "is_collision_avoided",
      "is_shown",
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
    const mixed = { is_shown: true, bogus: "x" } as unknown as Partial<LabelConfig>;
    expect(manager.setStyle("w5", { label: mixed })).toBe(true);
    expect(manager.getStyle("w5")!.label?.is_shown).toBe(true);
    expect(manager.getStyle("w5")!.provenance.label).toBe("intent");
    const stored = ui.c.label.getConfig("w5");
    expect(Object.keys(stored).sort()).toEqual([
      "color",
      "field",
      "format",
      "is_collision_avoided",
      "is_shown",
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
    });
    // Force the capability slot a vector write would read: the delegated path
    // must land on the component instead of the label intent store.
    const surface = manager.surfaceFor(manager.layerRegistry.get("w6")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    expect(manager.setStyle("w6", { label: { is_shown: false } })).toBe(true);
    expect(apply).toHaveBeenCalledWith({ label: { is_shown: false } });
    expect(ui.c.label.hasConfig("w6")).toBe(false);
    // The component's own write never reaches the dimension read: the seam
    // reports the stored intent (none here), not the provider's fields.
    const snap = manager.getStyle("w6")!;
    expect(snap.label?.is_shown).toBe(false);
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
    ui.events.on(EVENTS.LAYER_STYLE_CHANGED, payload => seen.push(payload.id));

    expect(manager.setStyle("w7", { label: { is_shown: true } })).toBe(true);

    expect(seen).toEqual(["w7"]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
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
    let currentShow = true;
    const apply = vi.fn((patch: { label?: { is_shown?: boolean } }) => {
      currentShow = patch.label?.is_shown ?? currentShow;
      return true;
    });
    manager.registerLayer({
      id: "w9",
      name: "W9",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: currentShow }),
      styleApply: apply,
    });
    const surface = manager.surfaceFor(manager.layerRegistry.get("w9")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("w9", { label: { is_shown: false } })).toBe(true);
    expect(publish).toHaveBeenLastCalledWith(
      "foliplus:layer:style-changed",
      { id: "w9" },
      { kind: "programmatic", via: "self" },
    );
    expect(manager.setLabelFromPanel("w9", { is_shown: true })).toBe(true);
    expect(publish).toHaveBeenLastCalledWith(
      "foliplus:layer:style-changed",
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
    });
    const surface = manager.surfaceFor(manager.layerRegistry.get("wa")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, label: "pane" };
    const publish = vi.spyOn(ui.events, "publish");

    expect(() => manager.setStyle("wa", { label: { is_shown: false } })).toThrow(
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
      "foliplus:layer:style-changed",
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
        label: { is_shown: true },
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
      "foliplus:layer:style-changed",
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
        label: { is_shown: true },
        border: { weight: asInvalidInput<number>("wide") },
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

    expect(manager.setStyle("wf", asInvalidInput<LayerStylePatch>({ bogus: {} }))).toBe(
      false,
    );
    expect(
      manager.setStyle("wf", { label: { size: asInvalidInput<number>("huge") } }),
    ).toBe(false);

    expect(ui.c.label.hasConfig("wf")).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("commits the changed domain when the other domain is a no-op", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wg", name: "WG", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wg", name: "WG", role: "overlay", layer });
    declareLabelCapability(manager, "wg");
    const surface = manager.surfaceFor(manager.layerRegistry.get("wg")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");
    const current = ui.c.label.getConfig("wg");

    expect(
      manager.setStyle("wg", {
        label: { is_shown: current.is_shown },
        border: { weight: 4 },
      }),
    ).toBe(true);
    flushStyleDimApply(FACE.STROKE, "wg", ui);

    expect(manager.getStyle("wg")!.border).toMatchObject({ weight: 4 });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("commits the label when the border domain is a no-op", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wh", name: "WH", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wh", name: "WH", role: "overlay", layer });
    declareLabelCapability(manager, "wh");
    const surface = manager.surfaceFor(manager.layerRegistry.get("wh")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    silenceLabelSideEffects(ui);
    expect(manager.setStyle("wh", { border: { weight: 2 } })).toBe(true);
    flushStyleDimApply(FACE.STROKE, "wh", ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wh", { label: { is_shown: true }, border: { weight: 2 } }),
    ).toBe(true);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      "foliplus:layer:style-changed",
      { id: "wh" },
      { kind: "programmatic", via: "self" },
    );
  });

  it("keeps a two-domain all-no-op patch silent", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wi", name: "WI", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wi", name: "WI", role: "overlay", layer });
    declareLabelCapability(manager, "wi");
    const surface = manager.surfaceFor(manager.layerRegistry.get("wi")!) as unknown as {
      capabilities: Record<string, unknown>;
    };
    surface.capabilities = { ...surface.capabilities, stroke: "native" };
    silenceLabelSideEffects(ui);
    const current = ui.c.label.getConfig("wi");
    expect(manager.setStyle("wi", { border: { weight: 7 } })).toBe(true);
    flushStyleDimApply(FACE.STROKE, "wi", ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wi", {
        label: { is_shown: current.is_shown },
        border: { weight: 7 },
      }),
    ).toBe(false);

    expect(publish).not.toHaveBeenCalled();
  });

  it("lets a delegated no-op domain through to the changed one", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "wj",
      name: "WJ",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true, borderWeight: 2 }),
      styleApply: apply,
    });
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wj", { label: { is_shown: true }, border: { weight: 5 } }),
    ).toBe(true);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ label: undefined, border: { weight: 5 } });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("keeps a delegated two-domain no-op silent", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "wk",
      name: "WK",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true, borderWeight: 2 }),
      styleApply: apply,
    });
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wk", { label: { is_shown: true }, border: { weight: 2 } }),
    ).toBe(false);

    expect(apply).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("refuses a delegated domain the component does not declare", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "wo",
      name: "WO",
      role: "overlay",
      layer: { options: {} },
      // Label-only component (the Measure shape): no border provider key.
      styleProvider: () => ({ labelShow: true }),
      styleApply: apply,
    });
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wo", { label: { is_shown: false }, border: { weight: 5 } }),
    ).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();

    // The declared domain alone still commits.
    expect(manager.setStyle("wo", { label: { is_shown: false } })).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("refuses a delegated label field the component does not declare", () => {
    const { manager, ui } = initFixture();
    manager.map.hasLayer.mockReturnValue(true);
    const apply = vi.fn(() => true);
    manager.registerLayer({
      id: "wp",
      name: "WP",
      role: "overlay",
      layer: { options: {} },
      styleProvider: () => ({ labelShow: true }),
      styleApply: apply,
    });
    const publish = vi.spyOn(ui.events, "publish");

    expect(manager.setStyle("wp", { label: { color: "#ffffff" } })).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("rejects a domain value that is not an object", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wl", name: "WL", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wl", name: "WL", role: "overlay", layer });
    declareLabelCapability(manager, "wl");
    silenceLabelSideEffects(ui);
    const publish = vi.spyOn(ui.events, "publish");

    expect(
      manager.setStyle("wl", asInvalidInput<LayerStylePatch>({ label: "nope" })),
    ).toBe(false);
    expect(
      manager.setStyle("wl", asInvalidInput<LayerStylePatch>({ border: [] })),
    ).toBe(false);

    expect(publish).not.toHaveBeenCalled();
  });

  it("reverts the label when the border owner throws", () => {
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wm", name: "WM", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wm", name: "WM", role: "overlay", layer });
    declareLabelCapability(manager, "wm");
    silenceLabelSideEffects(ui);
    const setConfig = vi.spyOn(ui.c.label, "setConfig");
    const deleteConfig = vi.spyOn(ui.c.label, "deleteConfig");
    const real = dimensionRegistry.getDimension;
    vi.spyOn(dimensionRegistry, "getDimension").mockImplementation((key: string) =>
      key === DIM.BORDER
        ? asDouble<LayerDimension<unknown>>({
            gate: () => true,
            value: () => ({}),
            write: () => {
              throw new Error("border boom");
            },
          })
        : real(key),
    );
    const publish = vi.spyOn(ui.events, "publish");

    expect(() =>
      manager.setStyle("wm", { label: { is_shown: true }, border: { weight: 2 } }),
    ).toThrow("border boom");

    // No silent partial commit: the label write was undone and nothing was
    // announced.
    expect(setConfig).toHaveBeenCalled();
    expect(deleteConfig).toHaveBeenCalledWith("wm");
    expect(ui.c.label.hasConfig("wm")).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("restores an existing label record when the border owner throws", () => {
    // The previous case leaves its dimension spy installed; restore before
    // capturing the real resolver for this one.
    vi.restoreAllMocks();
    const layer = wrap(makeLeaf({ value: 1 }));
    const { manager, ui } = initFixture({
      data: [{ id: "wn", name: "WN", role: "overlay", layer }],
    });
    manager.map.hasLayer.mockReturnValue(true);
    manager.registerLayer({ id: "wn", name: "WN", role: "overlay", layer });
    declareLabelCapability(manager, "wn");
    silenceLabelSideEffects(ui);
    expect(manager.setLabelFromPanel("wn", { color: "#123456" })).toBe(true);
    const before = ui.c.label.getConfig("wn");
    const real = dimensionRegistry.getDimension;
    vi.spyOn(dimensionRegistry, "getDimension").mockImplementation((key: string) =>
      key === DIM.BORDER
        ? asDouble<LayerDimension<unknown>>({
            gate: () => true,
            value: () => ({}),
            write: () => {
              throw new Error("border boom");
            },
          })
        : real(key),
    );
    const publish = vi.spyOn(ui.events, "publish");

    expect(() =>
      manager.setStyle("wn", { label: { is_shown: true }, border: { weight: 2 } }),
    ).toThrow("border boom");

    expect(ui.c.label.getConfig("wn")).toEqual(before);
    expect(publish).not.toHaveBeenCalled();
  });
});
