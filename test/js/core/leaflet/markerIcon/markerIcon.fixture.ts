// test/js/core/leaflet/markerIcon/markerIcon.fixture.ts
// Shared Leaflet/icon stubs for the markerIcon aspect tests.
import type * as L from "leaflet";
import { vi } from "vitest";

/** The glyph-probe flag the getComputedStyle stub below reads; the dedicated
 *  unavailable tests flip it. Declared once so suites use the same view. */
export const glyphProbeWindow = (
  w: Window,
): Window & { __glyphProbePainted?: boolean } =>
  w as Window & { __glyphProbePainted?: boolean };

/** A DivIcon stand-in: records the options it was built with, nothing else. */
export class TestDivIcon {
  options: L.DivIconOptions | undefined;
  constructor(options?: L.DivIconOptions) {
    this.options = options;
  }
}

/** The slice of an L.Icon these suites stub: constructible with an options
 *  record, plus the two hooks buildUrlIcon probes for. */
export interface IconStub {
  options: Record<string, unknown>;
  _createImg?: () => HTMLImageElement;
  _setIconStyles?: () => void;
}
export type IconStubCtor = new (opts?: Record<string, unknown>) => IconStub;

/** The typed view of `window.L` the suites swap class slots on. Each slot the
 *  suites replace is restated at the stub's real shape; the rest stays the
 *  genuine Leaflet namespace. */
export type MarkerIconLeaflet = Omit<typeof L, "Icon" | "DivIcon" | "divIcon"> & {
  Icon: IconStubCtor & { Default?: new () => object };
  DivIcon: typeof TestDivIcon;
  divIcon: {
    (options?: L.DivIconOptions): TestDivIcon;
    mock: { calls: Array<[options?: L.DivIconOptions]> };
  };
};
export const leafletOf = (w: Window): MarkerIconLeaflet => w.L as MarkerIconLeaflet;

/** The face of a built marker icon the suites read: the painted options
 *  always, the element factory when the branch produced one (the default-icon
 *  branch hands back a bare options carrier). buildMarkerIcon returns
 *  `unknown` (it may hand back the author untouched), so each suite narrows
 *  to exactly this face. */
export interface PaintedIcon {
  createIcon?: () => HTMLElement;
  createShadow?: () => unknown;
  options: {
    html?: string;
    iconSize?: [number, number];
    iconAnchor?: [number, number];
    [key: string]: unknown;
  };
}

/** Checked narrowing: a built icon must actually carry the painted options,
 *  and any factory it does carry must be callable; anything else is a broken
 *  build, not a cast. Plain runtime checks plus a predicate — no assertion. */
export const isPaintedIcon = (value: unknown): value is PaintedIcon => {
  if (typeof value !== "object" || value === null) return false;
  if (
    "createIcon" in value &&
    value.createIcon !== undefined &&
    typeof value.createIcon !== "function"
  ) {
    return false;
  }
  if (
    "createShadow" in value &&
    value.createShadow !== undefined &&
    typeof value.createShadow !== "function"
  ) {
    return false;
  }
  if (!("options" in value)) return false;
  const options: unknown = value.options;
  return typeof options === "object" && options !== null;
};

export const paintedIconOf = (value: unknown): PaintedIcon => {
  if (!isPaintedIcon(value)) {
    throw new Error("buildMarkerIcon did not return a painted icon face");
  }
  return value;
};

export const setupMarkerIconDom = (): void => {
  const leaflet = leafletOf(window);
  leaflet.Icon = Object.assign(
    class implements IconStub {
      options: Record<string, unknown> = {};
    },
    { Default: class {} },
  );
  leaflet.DivIcon = TestDivIcon;
  leaflet.divIcon = vi.fn((options?: L.DivIconOptions) => new TestDivIcon(options));
  // jsdom has no FontAwesome stylesheet, so getComputedStyle(..).content is
  // "none" and isGlyphAvailable probes every name unavailable. Stub it to a
  // glyph codepoint by default so the render tests exercise the paint path;
  // the dedicated unavailable test flips the flag back to "none".
  glyphProbeWindow(window).__glyphProbePainted = true;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, pseudo?: string | null) =>
      ({
        content:
          glyphProbeWindow(window).__glyphProbePainted && pseudo === "::before"
            ? '"\\f00a"'
            : "none",
      }) as CSSStyleDeclaration,
  );
};

export const teardownMarkerIconDom = (): void => {
  vi.clearAllMocks();
};

/** A marker-leaf stand-in: the options holder plus the setIcon write the
 *  apply walk performs. `options.icon` is whatever the walk last painted. */
/** The setIcon write with its call log, the face suites assert on. */
export type MarkerSetIcon = ((next: unknown) => MarkerLeaf) & {
  mock: { calls: Array<[next: unknown]> };
};

export interface MarkerLeaf {
  options: { icon?: unknown };
  setIcon: MarkerSetIcon;
  /** Internals Leaflet's Marker carries once mounted; suites that exercise
   *  the detach/mount arms write these onto the leaf. */
  _icon?: HTMLElement;
  _removeIcon?: () => void;
  _removeShadow?: () => void;
}
export const makeMarker = (icon?: unknown): MarkerLeaf => {
  const leaf: MarkerLeaf = {
    options: { icon },
    setIcon: vi.fn((next: unknown) => {
      leaf.options.icon = next;
      return leaf;
    }) as MarkerLeaf["setIcon"],
  };
  return leaf;
};

/** A group stand-in: eachLayer walks the given leaves in order. */
export interface MarkerGroup {
  options: Record<string, unknown>;
  eachLayer: (fn: (child: unknown) => void) => void;
}
export const makeMarkerGroup = (...markers: unknown[]): MarkerGroup => ({
  options: {},
  eachLayer: vi.fn((fn: (child: unknown) => void) => {
    for (const marker of markers) fn(marker);
  }) as MarkerGroup["eachLayer"],
});
