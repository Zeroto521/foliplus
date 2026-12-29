// originalDetail.test.ts
// The original-colors detail's P2 contract (the monochrome original readout):
//
// A monochrome author's ORIGINAL mode reads as ONE form-row holding the author's
// color swatch and fill opacity side by side, both readOnlyValue boxes — the
// shape the SOLID row uses, except nothing is editable (R3/R4). The swatch and
// the percentage are readouts of the author's own paint, never controls.
//
// Revert guard: if the monochrome form regresses to the cmap multi-row form (or
// to editable inputs), these assertions go red.
import type { LayerSeed } from "#test/control/LayerControl/seed.fixture.js";
import { initFixture, installLeafletGlobals } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FORM_CLASS } from "#ui/className/form.js";
import { PANEL_CLASS } from "#ui/className/panel.js";
import * as CONST from "#control/LayerControl/const.js";
import { FILL_DIMENSION } from "#control/LayerControl/ui/style/fill.js";

type LeafOpts = { fillColor?: string; fillOpacity?: number; fill?: boolean };

const makeFillLayer = (leafOpts: LeafOpts[], fillAuthor?: unknown) => {
  installLeafletGlobals();
  const leaves = leafOpts.map(opts => {
    const leaf = new L.Polygon() as L.Polygon & {
      options: LeafOpts;
      setStyle: ReturnType<typeof vi.fn>;
    };
    leaf.options = { ...opts };
    leaf.setStyle = vi.fn();
    return leaf;
  });
  const parent = {
    options: {},
    eachLayer: vi.fn((fn: (child: unknown) => void) =>
      leaves.forEach(child => fn(child)),
    ),
    getBounds: vi.fn(() => ({
      isValid: vi.fn(() => true),
      getSouthWest: vi.fn(() => ({ lat: 0, lng: 0 })),
      getNorthEast: vi.fn(() => ({ lat: 1, lng: 1 })),
    })),
    leaves,
  };
  const entry: LayerSeed = {
    id: "overlay1",
    name: "Polygons",
    role: "overlay",
    layer: parent,
  };
  if (fillAuthor !== undefined) entry.fillAuthor = fillAuthor;
  const { ui } = initFixture({
    data: [
      entry,
      {
        id: "base1",
        name: "OSM",
        role: "base",
        layer: { options: {}, setZIndex: vi.fn() },
        paneName: "tilePane",
      },
    ],
  });
  return { ui, layer: parent };
};

const modeSelect = (block: HTMLElement): HTMLSelectElement =>
  block.querySelector(`.${CONST.CLASSES.STYLE_FILL_MODE_SELECT}`) as HTMLSelectElement;

const detail = (block: HTMLElement): HTMLElement =>
  block.querySelector(`.${CONST.CLASSES.STYLE_FILL_DETAIL}`) as HTMLElement;

const text = (el: HTMLElement): string => (el.textContent ?? "").trim();
const opacityBoxOf = (root: HTMLElement): HTMLElement | null =>
  root.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_OPACITY}`);

const toRgb = (hex: string): string => {
  const h = hex.replace("#", "");
  if (h.length !== 6) return hex;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
};

const detailShows = (root: HTMLElement, needle: string): boolean => {
  const values: string[] = [root.textContent ?? ""];
  root.querySelectorAll("*").forEach(el => {
    const s = (el as HTMLElement).style;
    if (s.background) values.push(s.background);
    if (s.backgroundColor) values.push(s.backgroundColor);
    if (s.backgroundImage) values.push(s.backgroundImage);
    if (s.color) values.push(s.color);
  });
  const needles = [needle.toLowerCase(), toRgb(needle).toLowerCase()];
  return values.some(v => {
    const low = v.toLowerCase();
    return needles.some(n => low.includes(n));
  });
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("monochrome original detail (P2)", () => {
  it("paints the swatch and opacity as one readonly row", () => {
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      { perFeature: false, distinct: 1, stops: ["#aabbcc"] },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const select = modeSelect(block);
    expect(select.value).toBe("original");
    const d = detail(block);
    // R3: no editable controls anywhere in the original detail.
    expect(d.querySelector('input[type="color"]')).toBeNull();
    expect(d.querySelector('input[type="number"]')).toBeNull();
    // R4: one form-row holding both readouts, both readonly.
    const rows = Array.from(
      d.querySelectorAll(`.${PANEL_CLASS.FORM_ROW}`),
    ) as HTMLElement[];
    expect(rows).toHaveLength(1);
    const boxes = Array.from(rows[0].querySelectorAll(`.${PANEL_CLASS.READONLY}`));
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    const rowOfBoxes = boxes.map(b => b.closest(`.${PANEL_CLASS.FORM_ROW}`));
    expect(rowOfBoxes.every(r => r === rows[0])).toBe(true);
    // The two readouts carry the color and the percentage.
    expect(detailShows(rows[0], "#aabbcc")).toBe(true);
    expect(
      opacityBoxOf(rows[0])?.querySelector(
        `.${CONST.CLASSES.STYLE_FILL_ORIGINAL_VALUE}`,
      )?.textContent,
    ).toBe("45");
  });

  it("falls back to the constants when a fill leaf carries no options object", () => {
    // authorFillPaint: `node.options ?? {}` — a leaf whose options were wiped
    // (a streamed replacement, a bare duck) must not throw; the readout falls
    // back to the documented defaults, same as an empty layer.
    const { ui, layer } = makeFillLayer([{ fill: true }]);
    // The fixture always assigns options; drop them to exercise the `?? {}` arm.
    (layer as unknown as { leaves: { options?: unknown }[] }).leaves.forEach(leaf => {
      delete leaf.options;
    });
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    // Both default constants appear (no leaf value anywhere).
    expect(detailShows(d, "#cccccc")).toBe(true);
    expect(
      opacityBoxOf(d)?.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_VALUE}`)
        ?.textContent,
    ).toBe("20");
  });

  it("a per-feature author keeps the cmap multi-row original form", () => {
    // A per-feature author (explore cmap) keeps buildOriginalDetail's
    // multi-row form: the column row, the colors strip and the
    // method/count pair, nothing editable. The method box states Equal
    // Interval only when the record proves it; a stepped scale with no
    // provable method reads the dash instead of guessing.
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      {
        perFeature: true,
        distinct: 3,
        stops: ["#aabbcc", "#ccdd99", "#335566"],
        scale: { kind: "stepped", column: "value", levels: 3, method: null },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const select = modeSelect(block);
    expect(select.value).toBe("original");
    const d = detail(block);
    // R3: no editable controls in the original detail.
    expect(d.querySelector('input[type="color"]')).toBeNull();
    expect(d.querySelector('input[type="number"]')).toBeNull();
    // R4: the multi-row readout has at least two form rows.
    const rows = Array.from(
      d.querySelectorAll(`.${PANEL_CLASS.FORM_ROW}`),
    ) as HTMLElement[];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    // The colors strip is present and carries the caption as its name.
    const strip = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_STRIP}`);
    expect(strip).not.toBeNull();
    // A stepped scale with method:null reads the dash in the method box,
    // never a guessed classification name.
    const methodBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_METHOD}`);
    expect(methodBox).not.toBeNull();
    expect(text(methodBox as HTMLElement)).toBe("—");
  });

  it("a stepped scale with a provable method states Equal Interval", () => {
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      {
        perFeature: true,
        distinct: 3,
        stops: ["#aabbcc", "#ccdd99", "#335566"],
        scale: { kind: "stepped", column: "value", levels: 3, method: "equal" },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    const methodBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_METHOD}`);
    expect(methodBox).not.toBeNull();
    // The author explicitly proved equal intervals; the readout states it.
    const label = text(methodBox as HTMLElement);
    expect(label).not.toBe("—");
    expect(label.toLowerCase()).toContain("equal");
  });

  it("a continuous scale states Equal Interval by construction", () => {
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      {
        perFeature: true,
        distinct: 3,
        stops: ["#aabbcc", "#ccdd99", "#335566"],
        scale: { kind: "continuous", column: "value" },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    const methodBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_METHOD}`);
    expect(methodBox).not.toBeNull();
    const label = text(methodBox as HTMLElement);
    expect(label).not.toBe("—");
    expect(label.toLowerCase()).toContain("equal");
  });

  it("appends a read-only opacity row for the cmap original detail", () => {
    // The cmap original detail gains a read-only opacity row (after the scheme
    // row, before the border mode): the author's opacity is stated, not
    // editable.
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      {
        perFeature: true,
        distinct: 3,
        stops: ["#aabbcc", "#ccdd99", "#335566"],
        scale: { kind: "continuous", column: "value" },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    // R3: the row is read-only — no editable opacity input.
    expect(d.querySelector('input[type="number"]')).toBeNull();
    // The read-only opacity box carries the first leaf's fillOpacity.
    const opacityBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_OPACITY}`);
    expect(opacityBox).not.toBeNull();
    // The readout splits the value from its unit suffix, exactly like the
    // editable number field it replaces: a bare value span + a muted % unit.
    const valueSpan = opacityBox!.querySelector(
      `.${CONST.CLASSES.STYLE_FILL_ORIGINAL_VALUE}`,
    );
    expect(valueSpan?.textContent).toBe("45");
    const suffix = opacityBox!.querySelector(`.${FORM_CLASS.NUMBER_SUFFIX}`);
    expect(suffix?.textContent).toBe("foliplus.unit_pct");
    expect(opacityBox!.getAttribute("aria-label")).toBe(
      "LayerControl.style_fill_opacity (foliplus.unit_pct)",
    );
    // The row sits after the scheme row (the last row of the detail).
    const rows = Array.from(
      d.querySelectorAll(`.${PANEL_CLASS.FORM_ROW}`),
    ) as HTMLElement[];
    const last = rows.at(-1)!;
    expect(last.contains(opacityBox)).toBe(true);
  });

  it("the cmap original opacity box reads the first leaf fillOpacity", () => {
    const { ui } = makeFillLayer(
      [
        { fillColor: "#aabbcc", fillOpacity: 0.55, fill: true },
        { fillColor: "#ccdd99", fillOpacity: 0.3, fill: true },
      ],
      {
        perFeature: true,
        distinct: 2,
        stops: ["#aabbcc", "#ccdd99"],
        scale: { kind: "continuous", column: "value" },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    const opacityBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_OPACITY}`);
    expect(opacityBox).not.toBeNull();
    // First leaf wins: 0.55 reads 55% (not the second leaf's 30%).
    // First leaf wins: 0.55 reads 55% (not the second leaf's 30%).
    const valueSpan = opacityBox!.querySelector(
      `.${CONST.CLASSES.STYLE_FILL_ORIGINAL_VALUE}`,
    );
    expect(valueSpan?.textContent).toBe("55");
    expect(opacityBox!.querySelector(`.${FORM_CLASS.NUMBER_SUFFIX}`)).not.toBeNull();
  });
  it("the cmap original opacity box falls back to 20% when the leaf carries no fillOpacity", () => {
    // A per-feature author whose fill leaves never set a fillOpacity reads
    // the Leaflet default, not a fabricated number — the cmap fallback arm.
    const { ui } = makeFillLayer([{ fillColor: "#aabbcc", fill: true }], {
      perFeature: true,
      distinct: 1,
      stops: ["#aabbcc"],
      scale: { kind: "continuous", column: "value" },
    });
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    const opacityBox = d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_OPACITY}`);
    expect(opacityBox).not.toBeNull();
    const valueSpan = opacityBox!.querySelector(
      `.${CONST.CLASSES.STYLE_FILL_ORIGINAL_VALUE}`,
    );
    expect(valueSpan?.textContent).toBe("20");
    expect(opacityBox!.querySelector(`.${FORM_CLASS.NUMBER_SUFFIX}`)).not.toBeNull();
  });

  it("the cmap original opacity row is read-only (#953)", () => {
    const { ui } = makeFillLayer(
      [{ fillColor: "#aabbcc", fillOpacity: 0.45, fill: true }],
      {
        perFeature: true,
        distinct: 3,
        stops: ["#aabbcc", "#ccdd99", "#335566"],
        scale: { kind: "continuous", column: "value" },
      },
    );
    const block = FILL_DIMENSION.row!(ui, "overlay1");
    const d = detail(block);
    // The opacity row states a percentage, never a control: R3.
    expect(
      d.querySelector(`.${CONST.CLASSES.STYLE_FILL_ORIGINAL_OPACITY}`),
    ).not.toBeNull();
    expect(d.querySelector('input[type="number"]')).toBeNull();
  });
});
