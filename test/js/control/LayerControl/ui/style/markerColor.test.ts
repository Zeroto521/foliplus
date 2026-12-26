// control/LayerControl/ui/style/markerColor — the per-layer marker
// chassis color dimension (custom hex swatch + chassis opacity), orthogonal
// to the glyph and the glyph color. This file pins the DOM/panel-level
// contract: the gate's positive and negative carriers, the merged
// single-construction derive (chassis and glyph/color never split across two
// writes), the chassis-span structure (preset sprite / custom mask, span
// opacity leaves the glyph untouched), Reset restoring the author chassis
// without clearing a user glyph or icon color, and the persistence parser.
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
import {
  MARKER_COLOR_DIMENSION,
  applyMarkerColorToLayer,
  replayDeclaredMarkerColor,
  resetLayerMarkerColor,
} from "#control/LayerControl/ui/style/markerColor.js";
import { writeIntentKeys } from "#control/LayerControl/ui/style/registry.js";
import { FACE, flushStyleDimApply } from "#control/LayerControl/ui/style/styleBag.js";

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

const flushMarkerColor = (id: string) => flushStyleDimApply(FACE.MARKER_COLOR, id);

describe("MARKER_COLOR_DIMENSION.gate", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = fixtureWithMarkers([
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" })),
    ]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    vi.useRealTimers();
  });

  it("accepts an awesome-markers carrier (markerColor face declared)", () => {
    expect(MARKER_COLOR_DIMENSION.gate(ui, "overlay1")).toBe(true);
  });

  it("declines a plain divIcon carrier (no markerColor face)", () => {
    const plain = makeMarker({ type: "school" }, makePlainDivIconAuthor());
    const { ui: u2 } = fixtureWithMarkers([plain]);
    expect(MARKER_COLOR_DIMENSION.gate(u2, "overlay1")).toBe(false);
  });

  it("declines an <img>-based icon (Icon.Default / iconUrl)", () => {
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: u3 } = fixtureWithMarkers([img]);
    expect(MARKER_COLOR_DIMENSION.gate(u3, "overlay1")).toBe(false);
  });

  it("declines a leaf with no icon at all", () => {
    const bare = makeMarker({ type: "school" });
    const { ui: u4 } = fixtureWithMarkers([bare]);
    expect(MARKER_COLOR_DIMENSION.gate(u4, "overlay1")).toBe(false);
  });

  it("declines a non-marker layer (polygon)", () => {
    const layer = makeMarkerGroup(makePoly());
    const { ui: u5 } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    expect(MARKER_COLOR_DIMENSION.gate(u5, "overlay1")).toBe(false);
  });

  it("declines a layer not in the registry", () => {
    expect(MARKER_COLOR_DIMENSION.gate(ui, "nope")).toBe(false);
  });

  it("author default maps the author preset name to its hex", () => {
    const noPaint = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const { ui: uNoPaint } = fixtureWithMarkers([noPaint]);
    const row = MARKER_COLOR_DIMENSION.row(uNoPaint, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#38aadd");
  });
});

describe("buildMarkerColorRow", () => {
  let manager: LayerController;
  let ui: LayerUI;

  beforeEach(() => {
    ({ manager, ui } = fixtureWithMarkers([
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" })),
    ]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("renders the row for an awesome-markers carrier", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1");
    expect(row).not.toBeNull();
    expect(row!.classList.contains(CONST.CLASSES.STYLE_MARKER_COLOR_ROW)).toBe(true);
    expect(row!.querySelector("input[type=color]")).not.toBeNull();
    expect(row!.querySelector("input[type=number]")).not.toBeNull();
  });

  it("wraps the swatch in the shared inline flex shell", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]")!;
    expect(input.parentElement!.classList.contains("foliplus-form-inline")).toBe(true);
    expect(
      input.parentElement!.parentElement!.classList.contains("foliplus-form-control"),
    ).toBe(true);
  });

  it("snapshot falls back to the resolved author chassis with the 100% display default", () => {
    expect(MARKER_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { markerColor: "#38aadd", markerColorOpacity: 100 },
    });
  });

  it("snapshot reports an opacity-only intent segment verbatim (colour axis stays undefined)", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 30]]);
    expect(MARKER_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { markerColor: undefined, markerColorOpacity: 30 },
    });
  });

  it("snapshot reports a colour-only intent segment with undefined opacity (no invented 100)", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#ff0000"]]);
    expect(MARKER_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toEqual({
      icon: { markerColor: "#ff0000", markerColorOpacity: undefined },
    });
  });

  it("row is null when the layer is registered but not findable (findLayer null)", () => {
    const spy = vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    expect(MARKER_COLOR_DIMENSION.row(ui, "overlay1")).toBeNull();
    expect(MARKER_COLOR_DIMENSION.snapshot!(ui, "overlay1", undefined)).toBeUndefined();
    spy.mockRestore();
  });

  it("returns null for an <img>-based icon (capability gate negative)", () => {
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: u6 } = fixtureWithMarkers([img]);
    expect(MARKER_COLOR_DIMENSION.row(u6, "overlay1")).toBeNull();
  });

  it("shows the author preset hex as the default value", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#38aadd");
  });

  it("short-circuits on the first painted leaf for a multi-leaf layer", () => {
    const blue = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "blue" }),
    );
    const red = makeMarker(
      { type: "hospital" },
      makeAuthorIcon({ markerColor: "red" }),
    );
    const { ui: u } = fixtureWithMarkers([blue, red]);
    const row = MARKER_COLOR_DIMENSION.row(u, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#38aadd");
  });
  it("reads a nested group like the gate, not one level", () => {
    // The marker-color gate walks the whole tree (walkLeaf); the row must
    // read the same tree, so a nested group does not answer "no preset"
    // (then default blue) while the map draws the author's chassis.
    const inner = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "green" }),
    );
    const nested: any = makeMarkerGroup(inner);
    nested.options = {};
    nested.eachLayer = vi.fn((fn: (child: unknown) => void) => fn(inner));
    const { ui: uNested } = fixtureWithMarkers([nested]);
    const row = MARKER_COLOR_DIMENSION.row(uNested, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#72b026");
  });
  it("keeps a declared author preset unchanged (no fallback to blue)", () => {
    // Counterexample: a standard author that DECLARES a chassis preset must
    // show it, not the blue no-author-preset fallback.
    const declared = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "red" }),
    );
    const { ui: uDeclared } = fixtureWithMarkers([declared]);
    const row = MARKER_COLOR_DIMENSION.row(uDeclared, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#d63e2a");
  });

  it("falls through to the blue default when the author markerColor is empty", () => {
    const empty = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const { ui: u } = fixtureWithMarkers([empty]);
    const row = MARKER_COLOR_DIMENSION.row(u, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#38aadd");
  });

  it("shows the user's stored hex when one is set", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#d63e2a");
  });

  it("commits a hex from the swatch input event", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    input.value = "#72b026";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBe("#72b026");
  });

  it("commits a 0-100 opacity from the number field", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=number]") as HTMLInputElement;
    input.value = "50";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR_OPACITY)).toBe(50);
  });
});

describe("applyMarkerColorToLayer / commitMarkerColor / resetLayerMarkerColor", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let school: any;
  let authorIcon: any;

  beforeEach(() => {
    authorIcon = makeAuthorIcon({ markerColor: "blue" });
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

  it("commit writes the intent and schedules an apply", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    const intent = getIntent(ui, "overlay1", INTENT.MARKER_COLOR);
    expect(intent).toBe("#d63e2a");
    flushMarkerColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
    const written = school.options.icon;
    expect(written).not.toBe(authorIcon);
    const div = written.createIcon();
    expect(div.className).toContain("awesome-marker-icon-red");
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner.className).toContain("foliplus-marker-glyph");
  });

  it("preset hex at alpha 100 keeps the library sprite class and NO chassis span", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#38aadd" });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });

  it("preset hex below 100 takes a chassis span with the sprite background and span opacity", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#38aadd" });
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 50 });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.backgroundImage).toContain("url(");
    expect(span.style.opacity).toBe("0.5");
    expect(div.style.backgroundImage).toBe("none");
  });

  it("custom hex takes a chassis span with the sprite as a mask and background-color paint", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff9900" });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.maskImage).toContain("url(");
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
  });

  it("chassis opacity does NOT fade the glyph (span carries only the pin)", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#38aadd" });
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 0 });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span.style.opacity).toBe("0");
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner).not.toBeNull();
  });

  it("apply is a no-op without a marker-color intent", () => {
    applyMarkerColorToLayer(ui, "overlay1");
    expect(school.setIcon).not.toHaveBeenCalled();
    expect(school.options.icon).toBe(authorIcon);
  });

  it("merged construction: setting a glyph then a chassis keeps both", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON, { kind: "glyph", value: "star" }]]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#72b026" });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(div.className).toContain("awesome-marker-icon-green");
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-star");
  });

  it("merged construction: a user icon color survives the chassis write", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.ICON_COLOR, "#ff0000"]]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d252b9" });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(div.className).toContain("awesome-marker-icon-purple");
    expect(inner.style.color).toBe("rgb(255, 0, 0)");
  });

  it("carries the control's icon_prefix into the chassis write (fa-regular survives an opacity edit)", () => {
    const saved = (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix;
    (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix = "fa-regular";
    try {
      // ui.config is captured at construction, so re-mount with the regular
      // family in place (the fixture reads window.CONFIG once).
      ({ manager, ui } = fixtureWithMarkers([school]));
      window.localStorage.removeItem(CONST.STORAGE.KEY);
      MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#ff9900" });
      flushMarkerColor("overlay1");
      // The opacity edit re-derives the whole icon; the glyph family must
      // still be the control's regular one, never the default solid.
      MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 50 });
      flushMarkerColor("overlay1");
      const inner = school.options.icon.createIcon().querySelector("i") as HTMLElement;
      expect(inner.className).toContain("fa-regular");
      expect(inner.className).not.toContain("fa-solid");
    } finally {
      (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix = saved;
    }
  });

  it("keeps the control's icon_prefix on a chassis reset", () => {
    const saved = (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix;
    (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix = "fa-regular";
    try {
      ({ manager, ui } = fixtureWithMarkers([school]));
      window.localStorage.removeItem(CONST.STORAGE.KEY);
      MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
      flushMarkerColor("overlay1");
      resetLayerMarkerColor(ui, "overlay1");
      const inner = school.options.icon.createIcon().querySelector("i") as HTMLElement;
      expect(inner.className).toContain("fa-regular");
      expect(inner.className).not.toContain("fa-solid");
    } finally {
      (window as { CONFIG: Record<string, unknown> }).CONFIG.icon_prefix = saved;
    }
  });

  it("passes a declared icon size to the scale slot, not the chassis opacity", () => {
    // The reset re-derives the author chassis; the declared size must scale the
    // whole icon (the 7th argument), never land in the chassis-opacity slot
    // (which would both skip the scale and fade the pin to size/100).
    const layer = ui.c.findLayer("overlay1")!;
    layer.options.foliplus = { icon_size: 48 };
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    const div = school.options.icon.createIcon();
    expect(div.style.width).toBe("48px");
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });

  it("reset restores the author chassis and drops the intent", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    expect(school.options.icon).not.toBe(authorIcon);
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });

  it("reset with no author chassis, no glyph and no color skips the re-apply (both false arms)", () => {
    const plainAuthor = makePlainDivIconAuthor();
    const plainMarker = makeMarker({ type: "school" }, plainAuthor);
    ({ manager, ui } = fixtureWithMarkers([plainMarker]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    expect(plainMarker.options.icon).toBe(plainAuthor);
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });

  it("reset with no author chassis and a glyph but no icon color keeps the glyph on blue", () => {
    const plainAuthor = makePlainDivIconAuthor();
    const plainMarker = makeMarker({ type: "school" }, plainAuthor);
    ({ manager, ui } = fixtureWithMarkers([plainMarker]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    writeIntentKeys(ui, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
      [INTENT.MARKER_COLOR, "#d63e2a"],
    ]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    const div = plainMarker.options.icon.createIcon();
    expect(div.className).toContain("plain-div-icon");
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });

  it("reset preserves a user-set glyph (orthogonal)", () => {
    writeIntentKeys(ui, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
      [INTENT.MARKER_COLOR, "#d63e2a"],
    ]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-star");
  });

  it("reset preserves a user-set icon color (orthogonal)", () => {
    writeIntentKeys(ui, "overlay1", [
      [INTENT.ICON_COLOR, "#00ff00"],
      [INTENT.MARKER_COLOR, "#d63e2a"],
    ]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(inner.style.color).toBe("rgb(0, 255, 0)");
  });

  it("reset with no author chassis re-applies the user glyph/color on blue (else arm)", () => {
    const plainAuthor = makePlainDivIconAuthor();
    const plainMarker = makeMarker({ type: "school" }, plainAuthor);
    ({ manager, ui } = fixtureWithMarkers([plainMarker]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    writeIntentKeys(ui, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
      [INTENT.ICON_COLOR, "#00ff00"],
      [INTENT.MARKER_COLOR, "#d63e2a"],
    ]);
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(ui, "overlay1");
    flushMarkerColor("overlay1");
    const div = plainMarker.options.icon.createIcon();
    expect(div.className).toContain("plain-div-icon");
    expect(plainMarker.options.icon).not.toBe(plainAuthor);
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });

  it("reset skips a missing layer without throwing", () => {
    expect(() => resetLayerMarkerColor(ui, "nope")).not.toThrow();
  });

  it("reset is a no-op when the layer left the map", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    expect(() => resetLayerMarkerColor(ui, "overlay1")).not.toThrow();
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("set Marker Color changes the chassis only, NOT the glyph color", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    const div = school.options.icon.createIcon();
    const inner = div.querySelector("i") as HTMLElement;
    expect(div.className).toContain("awesome-marker-icon-red");
    expect(inner.style.color).toBe("blue");
  });

  it("commit on a multi-leaf layer walks every marker in one construction", () => {
    const a = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" }));
    const b = makeMarker({ type: "hospital" }, makeAuthorIcon({ markerColor: "red" }));
    const { ui: uMulti, manager: mgr } = fixtureWithMarkers([a, b]);
    MARKER_COLOR_DIMENSION.write!(uMulti, "overlay1", { value: "#72b026" });
    flushMarkerColor("overlay1");
    expect(a.setIcon).toHaveBeenCalled();
    expect(b.setIcon).toHaveBeenCalled();
    const divA = a.options.icon.createIcon();
    const divB = b.options.icon.createIcon();
    expect(divA.className).toContain("awesome-marker-icon-green");
    expect(divB.className).toContain("awesome-marker-icon-green");
    mgr?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
});

describe("markerColor dimension — surface integration", () => {
  it("registers the dimension with its own markerColor face", () => {
    expect(MARKER_COLOR_DIMENSION).toBeDefined();
    expect(MARKER_COLOR_DIMENSION.contentChange).toMatchObject({
      kind: "frame",
      face: FACE.MARKER_COLOR,
    });
  });
});

describe("markerColor dimension descriptor", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let school: any;
  beforeEach(() => {
    school = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" }));
    ({ manager, ui } = fixtureWithMarkers([school]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });
  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it("value returns the stored user value, else undefined", () => {
    expect(MARKER_COLOR_DIMENSION.value(ui, "overlay1")).toBeUndefined();
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    expect(MARKER_COLOR_DIMENSION.value(ui, "overlay1")).toEqual({ value: "#d63e2a" });
  });
  it("value returns the stored opacity when only the opacity is set", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 50]]);
    expect(MARKER_COLOR_DIMENSION.value(ui, "overlay1")).toEqual({ opacity: 50 });
  });
  it("write stores the value and schedules an apply", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: "#72b026" });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBe("#72b026");
    flushMarkerColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
  });
  it("write stores the opacity and schedules an apply", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 40 });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR_OPACITY)).toBe(40);
    flushMarkerColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
  });
  it("write ignores a non-string value", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { value: undefined });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });
  it("write ignores an out-of-range opacity", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 150 });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR_OPACITY)).toBeUndefined();
  });
  it("reset clears the persisted value", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    MARKER_COLOR_DIMENSION.reset!(ui, "overlay1");
    flushMarkerColor("overlay1");
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });
  it("valueSource reports user after a write, author before", () => {
    expect(MARKER_COLOR_DIMENSION.valueSource!(ui, "overlay1")).toBe("author");
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    expect(MARKER_COLOR_DIMENSION.valueSource!(ui, "overlay1")).toBe("intent");
  });
  it("valueSource reports user when only the opacity is set", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 30]]);
    expect(MARKER_COLOR_DIMENSION.valueSource!(ui, "overlay1")).toBe("intent");
  });
  it("contentChange when is true only once a marker-color intent exists", () => {
    const policy = MARKER_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    expect(policy.when!(ui, "overlay1")).toBe(false);
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    expect(policy.when!(ui, "overlay1")).toBe(true);
  });
  it("contentChange when is true for an opacity-only intent", () => {
    const policy = MARKER_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 50]]);
    expect(policy.when!(ui, "overlay1")).toBe(true);
  });
  it("row builds the color row for a capable carrier", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1") as HTMLElement;
    expect(row.classList.contains(CONST.CLASSES.STYLE_MARKER_COLOR_ROW)).toBe(true);
  });
  it("contentChange run applies the stored value", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d252b9"]]);
    const policy = MARKER_COLOR_DIMENSION.contentChange;
    if (policy.kind !== "frame") throw new Error("expected a frame policy");
    policy.run!(ui, "overlay1");
    flushMarkerColor("overlay1");
    expect(school.setIcon).toHaveBeenCalled();
    const div = school.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-purple");
  });
  it("apply is a no-op when findLayer returns null", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    vi.spyOn(ui.c, "findLayer").mockReturnValue(null as never);
    applyMarkerColorToLayer(ui, "overlay1");
    expect(school.setIcon).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it("valueSource reports none for an incapable carrier", () => {
    const img = makeMarker({ type: "school" }, makeImgAuthor());
    const { ui: uImg } = fixtureWithMarkers([img]);
    expect(MARKER_COLOR_DIMENSION.valueSource!(uImg, "overlay1")).toBe("none");
  });
});

// ── Branch-coverage: authorMarkerColorHex hex-author arm + unknown-name fallback,
// commitMarkerColorOpacity out-of-range guard, resetLayerMarkerColor hex-author
// + unknown-name arms, buildMarkerColorRow stored-opacity default, and the
// commitMarkerColor invalid-hex guard. Each closes a patch branch that the
// happy-path tests leave uncovered. ──
describe("markerColor branch coverage", () => {
  let manager: LayerController;
  let ui: LayerUI;
  let school: any;

  beforeEach(() => {
    school = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" }));
    ({ manager, ui } = fixtureWithMarkers([school]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("uses a hex author chassis as-is (authorMarkerColorHex hex arm)", () => {
    const hexAuthor = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "#a23336" }),
    );
    const { ui: uHex } = fixtureWithMarkers([hexAuthor]);
    const row = MARKER_COLOR_DIMENSION.row(uHex, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#a23336");
  });

  it("falls back to blue for an author chassis name that is neither preset nor hex", () => {
    const odd = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "chartreuse" }),
    );
    const { ui: uOdd } = fixtureWithMarkers([odd]);
    const row = MARKER_COLOR_DIMENSION.row(uOdd, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#38aadd");
  });

  it("the marker-color write ignores an out-of-range opacity", () => {
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: 150 });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR_OPACITY)).toBeUndefined();
    MARKER_COLOR_DIMENSION.write!(ui, "overlay1", { opacity: -5 });
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR_OPACITY)).toBeUndefined();
  });

  it("reset re-derives at a hex author chassis as-is", () => {
    const hexAuthor = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "#a23336" }),
    );
    const { ui: uHex } = fixtureWithMarkers([hexAuthor]);
    writeIntentKeys(uHex, "overlay1", [[INTENT.MARKER_COLOR, "#38aadd"]]);
    resetLayerMarkerColor(uHex, "overlay1");
    const written = hexAuthor.options.icon;
    const div = written.createIcon();
    expect(div.className).toContain("awesome-marker-icon-darkred");
  });

  it("reset falls back to blue for an author chassis name that is neither preset nor hex", () => {
    const odd = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "chartreuse" }),
    );
    const { ui: uOdd } = fixtureWithMarkers([odd]);
    writeIntentKeys(uOdd, "overlay1", [[INTENT.MARKER_COLOR, "#38aadd"]]);
    resetLayerMarkerColor(uOdd, "overlay1");
    const written = odd.options.icon;
    const div = written.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
  });

  it("reset falls back to blue for an inherited Object.prototype chassis name", () => {
    // MARKER_COLOR_PRESET_HEX is a plain object: the unguarded lookup answered
    // "constructor" with Object.prototype's constructor and that function
    // flowed into the icon paint as if it were a hex.
    const inherited = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "constructor" }),
    );
    const { ui: uInh } = fixtureWithMarkers([inherited]);
    writeIntentKeys(uInh, "overlay1", [[INTENT.MARKER_COLOR, "#38aadd"]]);
    resetLayerMarkerColor(uInh, "overlay1");
    const div = inherited.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
  });

  it("buildMarkerColorRow defaults the opacity to 100 when only a color is stored", () => {
    writeIntentKeys(ui, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const number = row.querySelector("input[type=number]") as HTMLInputElement;
    expect(number.value).toBe("100");
  });

  it("buildMarkerColorRow shows the stored opacity when one is set", () => {
    writeIntentKeys(ui, "overlay1", [
      [INTENT.MARKER_COLOR, "#d63e2a"],
      [INTENT.MARKER_COLOR_OPACITY, 50],
    ]);
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const number = row.querySelector("input[type=number]") as HTMLInputElement;
    expect(number.value).toBe("50");
  });

  it("commitMarkerColor ignores an invalid hex from the swatch", () => {
    const row = MARKER_COLOR_DIMENSION.row(ui, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    input.type = "text";
    input.value = "#12345";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getIntent(ui, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });
});
// ── Declaration channel: a foliplus={"marker_color": "<preset>"} on the
// layer is a read-time default the paint, the row and Reset all read. The
// author's own chassis wins over the declaration; the declaration wins over
// the derived blue; a panel pick (intent) wins over both. ──
describe("markerColor declaration channel", () => {
  let manager: LayerController;

  beforeEach(() => {
    ({ manager } = fixtureWithMarkers([
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "blue" })),
    ]));
    window.localStorage.removeItem(CONST.STORAGE.KEY);
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("a declared preset shows in the row when the author chassis is absent", () => {
    // Bare awesome-markers with NO author chassis: the declaration is the only
    // source, so the row default is the declared purple.
    const layer = makeMarkerGroup(
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" })),
    );
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    const row = MARKER_COLOR_DIMENSION.row(uDecl, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#d252b9");
  });

  it("a declared hex shows in the row when the author chassis is absent", () => {
    const layer = makeMarkerGroup(
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" })),
    );
    layer.options = { foliplus: { marker_color: "#00A6A6" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    const row = MARKER_COLOR_DIMENSION.row(uDecl, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#00a6a6");
  });

  it("replayDeclaredMarkerColor paints a declared hex on attach (no author chassis)", () => {
    const marker = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "#ff9900" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    replayDeclaredMarkerColor(uDecl, "overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.querySelector(".foliplus-marker-chassis")).not.toBeNull();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
  });

  it("an author chassis wins over the declaration in the row", () => {
    const layer = makeMarkerGroup(
      makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "green" })),
    );
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    const row = MARKER_COLOR_DIMENSION.row(uDecl, "overlay1")!;
    const input = row.querySelector("input[type=color]") as HTMLInputElement;
    expect(input.value).toBe("#72b026");
  });

  it("the paint chain reads author ?? declared ?? blue (declared wins when author absent)", () => {
    // An opacity-only write re-derives at the resolved chassis: with no author
    // chassis the declared purple is the paint.
    const marker = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    writeIntentKeys(uDecl, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 50]]);
    applyMarkerColorToLayer(uDecl, "overlay1");
    flushMarkerColor("overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-purple");
  });

  it("the paint chain falls to the derived blue when author and declaration are both absent", () => {
    const marker = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const layer = makeMarkerGroup(marker);
    const { ui: uNoDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    writeIntentKeys(uNoDecl, "overlay1", [[INTENT.MARKER_COLOR_OPACITY, 50]]);
    applyMarkerColorToLayer(uNoDecl, "overlay1");
    flushMarkerColor("overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-blue");
  });

  it("reset returns to the declared chassis when no author chassis exists", () => {
    const marker = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    writeIntentKeys(uDecl, "overlay1", [
      [INTENT.ICON, { kind: "glyph", value: "star" }],
      [INTENT.MARKER_COLOR, "#d63e2a"],
    ]);
    MARKER_COLOR_DIMENSION.write!(uDecl, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(uDecl, "overlay1");
    flushMarkerColor("overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-purple");
    expect(getIntent(uDecl, "overlay1", INTENT.MARKER_COLOR)).toBeUndefined();
  });

  it("reset keeps the author chassis when one exists (declaration is lower priority)", () => {
    const marker = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "green" }),
    );
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    writeIntentKeys(uDecl, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    MARKER_COLOR_DIMENSION.write!(uDecl, "overlay1", { value: "#d63e2a" });
    flushMarkerColor("overlay1");
    resetLayerMarkerColor(uDecl, "overlay1");
    flushMarkerColor("overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-green");
  });

  it("replayDeclaredMarkerColor paints a declared chassis on attach (no author chassis)", () => {
    const marker = makeMarker({ type: "school" }, makeAuthorIcon({ markerColor: "" }));
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    replayDeclaredMarkerColor(uDecl, "overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-purple");
  });

  it("replayDeclaredMarkerColor is a no-op when the layer has an intent", () => {
    const author = makeAuthorIcon({ markerColor: "" });
    const marker = makeMarker({ type: "school" }, author);
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    // The attach sweep already painted the declared purple (no intent yet);
    // a stored intent now means replay must NOT repaint.
    const callsBefore = marker.setIcon.mock.calls.length;
    writeIntentKeys(uDecl, "overlay1", [[INTENT.MARKER_COLOR, "#d63e2a"]]);
    replayDeclaredMarkerColor(uDecl, "overlay1");
    expect(marker.setIcon.mock.calls.length).toBe(callsBefore);
  });

  it("replayDeclaredMarkerColor is a no-op with no declaration", () => {
    const author = makeAuthorIcon({ markerColor: "" });
    const marker = makeMarker({ type: "school" }, author);
    const layer = makeMarkerGroup(marker);
    const { ui: uNoDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    replayDeclaredMarkerColor(uNoDecl, "overlay1");
    expect(marker.setIcon).not.toHaveBeenCalled();
    expect(marker.options.icon).toBe(author);
  });

  it("replayDeclaredMarkerColor does not paint over an author chassis", () => {
    const marker = makeMarker(
      { type: "school" },
      makeAuthorIcon({ markerColor: "green" }),
    );
    const layer = makeMarkerGroup(marker);
    layer.options = { foliplus: { marker_color: "purple" } };
    const { ui: uDecl } = initFixture({
      data: [{ id: "overlay1", name: "CM", role: "overlay", layer }, BASE_LAYER],
    });
    replayDeclaredMarkerColor(uDecl, "overlay1");
    const div = marker.options.icon.createIcon();
    expect(div.className).toContain("awesome-marker-icon-green");
  });
});
