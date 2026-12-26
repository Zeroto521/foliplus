// control/LayerControl/ui/style/iconColor — the per-layer icon
// color dimension (awesome-markers `iconColor` face), orthogonal to the
// glyph. This file pins the DOM/panel-level contract: the gate's positive
// and negative carriers, the merged single-construction derive (color and
// glyph never split across two writes), Reset restoring the author paint
// without clearing a user glyph, and the persistence parser.
import {
  initFixture,
  makeAuthorIcon,
  makeImgAuthor,
  makePlainDivIconAuthor,
} from "../fixture.js";
import { BASE_LAYER } from "./border.fixture.js";
import { makeMarker, makeMarkerGroup } from "./icon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { INTENT, getIntent } from "#control/LayerControl/ui/intent.js";
import { applyIconToLayer } from "#control/LayerControl/ui/style/icon.js";
import {
  ICON_COLOR_DIMENSION,
  applyIconColorToLayer,
  resetLayerIconColor,
} from "#control/LayerControl/ui/style/iconColor.js";
import { writeIntentKeys } from "#control/LayerControl/ui/style/registry.js";
import { FACE, flushStyleDimApply } from "#control/LayerControl/ui/style/styleBag.js";

// The shared L stub (test/js/setup.ts) defines no Icon key. The core
// markerIcon module reads L.Icon.Default; provide a minimal Default class so
// `author instanceof L.Icon.Default` does not throw.
class TestDivIcon {
  options: any;
  constructor(options: any) {
    this.options = options;
  }
}
beforeEach(() => {
  window.L.Icon = { Default: class {} };
  window.L.DivIcon = TestDivIcon;
  window.L.divIcon = vi.fn((options: unknown) => new TestDivIcon(options as never));
  (window as Record<string, unknown>).__glyphProbePainted = true;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, pseudo?: string | null) =>
      ({
        content:
          (window as Record<string, unknown>).__glyphProbePainted && pseudo === "::before"
            ? '"\\f00a"'
            : "none",
      }) as CSSStyleDeclaration,
  );
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  (window as Record<string, unknown>).__glyphProbePainted = true;
});

const makePoly = (): any => ({
  options: {},
  setStyle: vi.fn(),
  getLatLngs: () => [
    [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 0 },
      { lat: 0, lng: 1 },
    ],
  ],
});

const fixtureWithMarkers = (markers: any[]) => {
  const layer = makeMarkerGroup(...markers);
  const fixture = initFixture({
    data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
  });
  return { ...fixture, layer };
};

const flushIconColor = (id: string) => flushStyleDimApply(FACE.ICON_COLOR, id);

describe("ICON_COLOR_DIMENSION.gate", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = fixtureWithMarkers([
      makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "blue" })),
    ]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    vi.useRealTimers();
  });

  it("accepts an awesome-markers carrier (iconColor face declared)", () => {
    expect(ICON_COLOR_DIMENSION.gate(ui, "overlay1")).toBe(true);
  });

  it("declaredOrAuthorIconColor short-circuits after the first painted leaf", () => {
    const a = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "#3366ff" }));
    const b = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "#ff0000" }));
    const { ui: u2 } = fixtureWithMarkers([a, b]);
    const row = ICON_COLOR_DIMENSION.row!(u2, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#3366ff");
  });

  it("accepts a plain divIcon carrier (div-based, glyph insertable)", () => {
    // Lead decision 1: a div-type icon (plain DivIcon / awesome-markers) can
    // hold a glyph node even if the author drew none — the probe is "native".
    const plain = makeMarker({ type: "school" }, makePlainDivIconAuthor());
    const { ui: u2 } = fixtureWithMarkers([plain]);
    expect(ICON_COLOR_DIMENSION.gate(u2, "overlay1")).toBe(true);
  });

  it("declines an <img>-based icon (Icon.Default / iconUrl)", () => {
    // The negative carrier: an <img> has no children, so no glyph node can
    // be inserted — the probe reads "none" and the row never renders.
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: u5 } = fixtureWithMarkers([img]);
    expect(ICON_COLOR_DIMENSION.gate(u5, "overlay1")).toBe(false);
  });

  it("declines a leaf with no icon at all", () => {
    const bare = makeMarker({ type: "school" });
    const { ui: u3 } = fixtureWithMarkers([bare]);
    expect(ICON_COLOR_DIMENSION.gate(u3, "overlay1")).toBe(false);
  });

  it("declines a non-marker layer (polygon)", () => {
    const layer = makeMarkerGroup(makePoly());
    const { ui: u4 } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    expect(ICON_COLOR_DIMENSION.gate(u4, "overlay1")).toBe(false);
  });

  it("declines a layer not in the registry", () => {
    expect(ICON_COLOR_DIMENSION.gate(ui, "nope")).toBe(false);
  });

  it("snapshot falls back to the author glyph colour with the 100% display default", () => {
    expect(ICON_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { color: "blue", colorOpacity: 100 },
    });
  });

  it("snapshot reports an opacity-only intent segment verbatim (colour axis stays undefined)", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    expect(ICON_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { color: undefined, colorOpacity: 40 },
    });
  });

  it("snapshot reports a colour-only intent segment with undefined opacity (no invented 100)", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    expect(ICON_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { color: "#ff0000", colorOpacity: undefined },
    });
  });

  it("declaredOrAuthorIconColor walks past a layer that left the map", () => {
    vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1");
    expect(row).not.toBeNull();
    const input = row!.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#ffffff");
    // The snapshot face takes the same path: no layer to read → no invented value.
    expect(ICON_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toBeUndefined();
    vi.restoreAllMocks();
  });
});

describe("buildIconColorRow", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = fixtureWithMarkers([
      makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "blue" })),
    ]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("renders the row for an awesome-markers carrier", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1");
    expect(row).not.toBeNull();
    expect(row!.classList.contains(CONST.CLASSES.STYLE_ICON_COLOR_ROW)).toBe(true);
    expect(row!.querySelector("input[type=color]")).not.toBeNull();
  });

  it("wraps the swatch in the shared inline flex shell", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]")!;
    expect(input.parentElement!.classList.contains("foliplus-form-inline")).toBe(true);
    expect(
      input.parentElement!.parentElement!.classList.contains("foliplus-form-control"),
    ).toBe(true);
  });

  it("renders the glyph-opacity number field on the same inline shell", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=number]") as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.parentElement!.classList.contains("foliplus-form-number-group")).toBe(
      true,
    );
    expect(
      input.parentElement!.parentElement!.classList.contains("foliplus-form-inline"),
    ).toBe(true);
    expect(input.value).toBe("100");
  });

  it("shows the user's stored opacity when one is set", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 50]]);
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=number]") as HTMLInputElement;
    expect(input.value).toBe("50");
  });

  it("commits a user opacity from the number field", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=number]") as HTMLInputElement;
    input.value = "25";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBe(25);
  });

  it("returns null for an <img>-based icon (capability gate negative)", () => {
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: u6 } = fixtureWithMarkers([img]);
    expect(ICON_COLOR_DIMENSION.row!(u6, "overlay1")).toBeNull();
  });

  it("shows the author color as the default value", () => {
    // A hex author color survives the row's color-input normalisation.
    const hex = makeMarker(
      { type: "school" },
      makeAuthorIcon({ iconColor: "#3366ff" }),
    );
    const { ui: uHex } = fixtureWithMarkers([hex]);
    const row = ICON_COLOR_DIMENSION.row!(uHex, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#3366ff");
  });
  it("shows the author's inline glyph color when the icon declares none", () => {
    // A custom DivIcon paints its glyph inline and declares no iconColor
    // option. The row must read the SAME paint the derive reads (inline
    // color first) — this is the row/map divergence this suite guards.
    const custom = makeMarker(
      { type: "school" },
      makeAuthorIcon({ iconColor: "", innerColor: "#800080" }),
    );
    const { ui: uCustom } = fixtureWithMarkers([custom]);
    const row = ICON_COLOR_DIMENSION.row!(uCustom, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#800080");
  });

  it("shows the author's color for a nested group, like the gate", () => {
    // The gate walks the whole tree (walkLeaf); the row must read the same
    // tree, so a nested group does not report a default while the map draws
    // the author's paint.
    const inner = makeMarker(
      { type: "school" },
      makeAuthorIcon({ iconColor: "#3366ff" }),
    );
    const nested: any = makeMarkerGroup(inner);
    nested.options = {};
    nested.eachLayer = vi.fn((fn: (child: unknown) => void) => fn(inner));
    const { ui: uNested } = fixtureWithMarkers([nested]);
    const row = ICON_COLOR_DIMENSION.row!(uNested, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#3366ff");
  });
  it("keeps a declared author color unchanged (no fallback to #ffffff)", () => {
    // Counterexample: a standard author that DECLARES a color must show it,
    // not the white no-author-paint fallback.
    const declared = makeMarker(
      { type: "school" },
      makeAuthorIcon({ iconColor: "#ff0000" }),
    );
    const { ui: uDeclared } = fixtureWithMarkers([declared]);
    const row = ICON_COLOR_DIMENSION.row!(uDeclared, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#ff0000");
  });

  it("shows the user's stored color when one is set", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#ff0000");
  });
  it("commits a valid color from the swatch input event", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    input.value = "#12abef";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBe("#12abef");
  });
  it("ignores an invalid hex from the swatch input event", () => {
    const row = ICON_COLOR_DIMENSION.row!(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    // A color input coerces any value to a valid hex (or #000000), so the
    // guard's invalid arm is only reachable when the input carries a
    // non-hex string — exercise it by switching the input to text so the
    // handler's /^#[0-9a-f]{6}$/ guard fires and the write is skipped.
    input.type = "text";
    input.value = "red";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
  });
});

describe("applyIconColorToLayer / commitIconColor / resetLayerIconColor", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let school: any;
  let authorIcon: any;

  beforeEach(() => {
    authorIcon = makeAuthorIcon({ iconColor: "blue" });
    school = makeMarker({ type: "school" }, authorIcon);
    ({ manager, ui } = fixtureWithMarkers([school]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("commitIconColorOpacity stores a rounded 0-100 integer", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 50 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBe(50);
    flushIconColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
  });

  it("commitIconColorOpacity ignores an out-of-range value", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 150 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBeUndefined();
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: -5 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBeUndefined();
  });

  it("commit writes the intent and schedules an apply", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#00ff00" });
    const intent = getIntent(ui, "overlay1", INTENT.ICON_COLOR);
    expect(intent).toBe("#00ff00");
    flushIconColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
    const written = school.options.icon;
    expect(written).not.toBe(authorIcon);
    // The derived icon carries the color in ONE construction with the glyph.
    const div = written.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
    expect(inner.className).toContain("foliplus-marker-glyph");
  });

  it("apply is a no-op without a color intent", () => {
    applyIconColorToLayer(ui, "overlay1");
    expect(school.setIcon).not.toHaveBeenCalled();
    expect(school.options.icon).toBe(authorIcon);
  });
  it("apply with only an opacity keeps the author color and changes the alpha", () => {
    // The author paints an iconColor hex; an opacity-only write must keep
    // that color and only change the alpha (compose needs a parsable hex —
    // a named author color is not a glyph source).
    const blueAuthor = makeAuthorIcon({ iconColor: "#0000ff" });
    const blueSchool = makeMarker({ type: "school" }, blueAuthor);
    const { manager: m2, ui: ui2 } = fixtureWithMarkers([blueSchool]);
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    writeIntentKeys(ui2, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    applyIconColorToLayer(ui2, "overlay1");
    flushIconColor("overlay1");
    const div = blueSchool.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgba(0, 0, 255, 0.4)");
    expect(getIntent(ui2, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
    expect(getIntent(ui2, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBe(40);
    m2?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });
  it("apply with only an opacity and no author paint falls back to white", () => {
    const bareAuthor = makeAuthorIcon({ iconColor: "" });
    const bareSchool = makeMarker({ type: "school" }, bareAuthor);
    const { manager: m3, ui: ui3 } = fixtureWithMarkers([bareSchool]);
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    writeIntentKeys(ui3, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    applyIconColorToLayer(ui3, "overlay1");
    flushIconColor("overlay1");
    const div = bareSchool.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgba(255, 255, 255, 0.4)");
    m3?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("merged construction: setting a glyph then a color keeps both", () => {
    // Simulate the glyph dimension having already written its intent.
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON, { kind: "glyph", value: "star" }]]);
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    // The glyph survived the color write (single construction merged both).
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-star");
    expect(inner.style.color).toBe("rgb(255, 0, 0)");
  });

  it("merged construction: setting a color then a glyph keeps both", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#00ff00" });
    flushIconColor("overlay1");
    // Now the glyph dimension writes its intent and applies (applyIconToLayer
    // merges the current color into the same derived construction).
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON, { kind: "glyph", value: "star" }]]);
    applyIconToLayer(ui, "overlay1");
    flushStyleDimApply(FACE.ICON, "overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    // The color survived the glyph write.
    expect(inner.className).toContain("fa-star");
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
  });

  it("reset restores the author paint and drops the intent", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    expect(school.options.icon).not.toBe(authorIcon);
    resetLayerIconColor(ui, "overlay1");
    flushIconColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    // Reset restored the author paint: the author declares iconColor "blue",
    // so the derived icon paints blue (white is only the no-author-color
    // fallback). The glyph is re-derived in the SAME construction.
    expect(inner.style.color).toBe("blue");
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBeUndefined();
  });

  it("reset restores the declared icon color when the layer declares one", () => {
    // The declared face is the read-time default Reset returns to: a foliplus
    // icon declaration must take the declared branch, not the author paint.
    const declaredSchool = makeMarker(
      { type: "school" },
      makeAuthorIcon({ iconColor: "#ff0000" }),
    );
    const declaredGroup: any = {
      options: { foliplus: { icon: { color: "#00ff00", colorOpacity: 60 } } },
      eachLayer: (fn: (child: unknown) => void) => fn(declaredSchool),
    };
    const { ui: uDeclared, manager: mDeclared } = initFixture({
      data: [
        { id: "overlay1", name: "CM", role: "overlay", layer: declaredGroup },
        BASE_LAYER,
      ],
    });
    ICON_COLOR_DIMENSION.write!(uDeclared, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    resetLayerIconColor(uDeclared, "overlay1");
    flushIconColor("overlay1");
    const div = declaredSchool.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgba(0, 255, 0, 0.6)");
    mDeclared?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("reset falls back to white when a declared face carries no color", () => {
    // A declared face with only a glyph still takes the declared branch, but
    // the color read is null: the reset must paint the white fallback.
    const bareSchool = makeMarker({}, makeAuthorIcon({ iconColor: "" }));
    const bareGroup: any = {
      options: { foliplus: { icon: { glyph: "star" } } },
      eachLayer: (fn: (child: unknown) => void) => fn(bareSchool),
    };
    const { ui: uBare, manager: mBare } = initFixture({
      data: [
        { id: "overlay1", name: "CM", role: "overlay", layer: bareGroup },
        BASE_LAYER,
      ],
    });
    resetLayerIconColor(uBare, "overlay1");
    flushIconColor("overlay1");
    const div = bareSchool.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(255, 255, 255)");
    mBare?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("reset preserves a user-set glyph (orthogonal)", () => {
    // User set both a glyph and a color.
    writeIntentKeys(ui, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
      [INTENT.ICON_COLOR, "#ff0000"],
    ]);
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    // Reset the color only — the glyph must survive.
    resetLayerIconColor(ui, "overlay1");
    flushIconColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-star");
  });

  it("reset skips a missing layer without throwing", () => {
    expect(() => resetLayerIconColor(ui, "nope")).not.toThrow();
  });

  it("reset is a no-op when the layer left the map", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    expect(() => resetLayerIconColor(ui, "overlay1")).not.toThrow();
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("reset with no author paint re-applies the user glyph", () => {
    // An author that declares no iconColor (empty = no paint): reset must
    // restore the author icon and re-apply the current user glyph so the
    // glyph survives (the no-author-paint branch).
    const noPaint = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "" }));
    const { ui: uNoPaint, manager: mgr } = fixtureWithMarkers([noPaint]);
    writeIntentKeys(uNoPaint, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
    ]);
    ICON_COLOR_DIMENSION.write!(uNoPaint, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    resetLayerIconColor(uNoPaint, "overlay1");
    flushIconColor("overlay1");
    const div = noPaint.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-star");
    mgr?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it("reset with no author paint and no user glyph restores the author icon", () => {
    const noPaint = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "" }));
    const { ui: uNoPaint, manager: mgr } = fixtureWithMarkers([noPaint]);
    const authorBefore = noPaint.options.icon;
    ICON_COLOR_DIMENSION.write!(uNoPaint, "overlay1", { value: "#ff0000" });
    flushIconColor("overlay1");
    expect(noPaint.options.icon).not.toBe(authorBefore);
    resetLayerIconColor(uNoPaint, "overlay1");
    flushIconColor("overlay1");
    expect(noPaint.options.icon).toBe(authorBefore);
    mgr?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it("set Icon Color changes the glyph color only, NOT the chassis", () => {
    // Lead decision 3: the icon color dimension must NOT touch the pin chassis.
    // The derived icon's outer div (chassis) keeps the author's paint
    // (className, backgroundImage, backgroundPosition, size, anchor),
    // while the inner <i> (glyph) carries the new color.
    const authorDiv = authorIcon.createIcon();
    const before = {
      className: authorDiv.className,
      backgroundImage: authorDiv.style.backgroundImage,
      backgroundPosition: authorDiv.style.backgroundPosition,
      width: authorDiv.style.width,
      height: authorDiv.style.height,
    };
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#00ff00" });
    flushIconColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    // Chassis unchanged.
    expect(div.className).toBe(before.className);
    expect(div.style.backgroundImage).toBe(before.backgroundImage);
    expect(div.style.backgroundPosition).toBe(before.backgroundPosition);
    expect(div.style.width).toBe(before.width);
    expect(div.style.height).toBe(before.height);
    // Glyph changed.
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
  });
});

describe("iconColor dimension — surface integration", () => {
  it("registers the dimension with the iconColor face", () => {
    // The dimension must declare its own face so it never fights the icon
    // dimension over one coalescer slot (registry.test pins the faces set).
    expect(ICON_COLOR_DIMENSION).toBeDefined();
    expect(ICON_COLOR_DIMENSION.contentChange).toMatchObject({
      kind: "frame",
      face: FACE.ICON_COLOR,
    });
  });
});
describe("iconColor dimension descriptor", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let school: any;
  beforeEach(() => {
    school = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "blue" }));
    ({ manager, ui } = fixtureWithMarkers([school]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });
  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it("value returns the stored user color and opacity, else undefined", () => {
    expect(ICON_COLOR_DIMENSION.value(ui, "overlay1")).toBeUndefined();
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    expect(ICON_COLOR_DIMENSION.value(ui, "overlay1")).toEqual({ value: "#ff0000" });
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    expect(ICON_COLOR_DIMENSION.value(ui, "overlay1")).toEqual({
      value: "#ff0000",
      opacity: 40,
    });
  });
  it("value reports only the opacity when the color was never written", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    expect(ICON_COLOR_DIMENSION.value(ui, "overlay1")).toEqual({
      value: undefined,
      opacity: 40,
    });
  });

  it("write stores the opacity and schedules an apply", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 60 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBe(60);
    flushIconColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
  });
  it("write stores the color and schedules an apply", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#00ff00" });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBe("#00ff00");
    flushIconColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
  });
  it("write ignores a non-string value", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { value: undefined });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
  });
  it("write ignores an out-of-range opacity", () => {
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 150 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBeUndefined();
    ICON_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: -5 });
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR_OPACITY)).toBeUndefined();
  });

  it("reset clears the persisted color", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    ICON_COLOR_DIMENSION.reset!(ui, "overlay1");
    flushIconColor("overlay1");
    expect(getIntent(ui, "overlay1", INTENT.ICON_COLOR)).toBeUndefined();
  });
  it("valueSource reports user after a write, author before", () => {
    expect(ICON_COLOR_DIMENSION.valueSource!(ui, "overlay1")).toBe("author");
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    expect(ICON_COLOR_DIMENSION.valueSource!(ui, "overlay1")).toBe("intent");
  });
  it("contentChange when is true only once a color intent exists", () => {
    const policy = ICON_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    expect(policy.when!(ui, "overlay1")).toBe(false);
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    expect(policy.when!(ui, "overlay1")).toBe(true);
  });
  it("contentChange when is also true once only an opacity intent exists", () => {
    const policy = ICON_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR_OPACITY, 40]]);
    expect(policy.when!(ui, "overlay1")).toBe(true);
  });

  it("row builds the swatch row for a capable carrier", () => {
    const row = ICON_COLOR_DIMENSION.row(ui, "overlay1") as HTMLElement;
    expect(row.classList.contains(CONST.CLASSES.STYLE_ICON_COLOR_ROW)).toBe(true);
  });
  it("contentChange run applies the stored color", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#00ff00"]]);
    const policy = ICON_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    policy.run!(ui, "overlay1");
    flushIconColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
  });
  it("apply is a no-op when findLayer returns null", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    applyIconColorToLayer(ui, "overlay1");
    expect(school.setIcon).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it("valueSource reports none for an incapable carrier", () => {
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: uImg } = fixtureWithMarkers([img]);
    expect(ICON_COLOR_DIMENSION.valueSource!(uImg, "overlay1")).toBe("none");
  });
  it("row falls back to #ffffff when neither the user nor author paints", () => {
    const noPaint = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "" }));
    const { ui: uNoPaint } = fixtureWithMarkers([noPaint]);
    const row = ICON_COLOR_DIMENSION.row!(uNoPaint, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#ffffff");
  });
  it("commit on a multi-leaf layer walks every marker in one construction", () => {
    const a = makeMarker({ type: "school" }, makeAuthorIcon({ iconColor: "blue" }));
    const b = makeMarker({ type: "hospital" }, makeAuthorIcon({ iconColor: "red" }));
    const { ui: uMulti, manager: mgr } = fixtureWithMarkers([a, b]);
    ICON_COLOR_DIMENSION.write!(uMulti, "overlay1", { value: "#00ff00" });
    flushIconColor("overlay1");
    expect(a.setIcon).toHaveBeenCalled();
    expect(b.setIcon).toHaveBeenCalled();
    mgr?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
});
