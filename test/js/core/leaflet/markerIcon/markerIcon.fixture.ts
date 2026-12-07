// test/js/core/leaflet/markerIcon/markerIcon.fixture.ts
// Shared Leaflet/icon stubs for the markerIcon aspect tests.
import { vi } from "vitest";

export class TestDivIcon {
  options: any;
  constructor(options: any) {
    this.options = options;
  }
}
export const setupMarkerIconDom = (): void => {
  (window.L as any).Icon = { Default: class {} };
  (window.L as any).DivIcon = TestDivIcon;
  (window.L as any).divIcon = vi.fn((options: any) => new TestDivIcon(options));
  // jsdom has no FontAwesome stylesheet, so getComputedStyle(..).content is
  // "none" and glyphAvailable probes every name unavailable. Stub it to a
  // glyph codepoint by default so the render tests exercise the paint path;
  // the dedicated unavailable test flips the flag back to "none".
  (window as any).__glyphProbePainted = true;
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, pseudo?: string | null) =>
      ({
        content:
          (window as any).__glyphProbePainted && pseudo === "::before"
            ? '"\\f00a"'
            : "none",
      }) as CSSStyleDeclaration,
  );
};

export const teardownMarkerIconDom = (): void => {
  vi.clearAllMocks();
};

export const makeMarker = (icon?: unknown): any => {
  const leaf: any = {
    options: { icon },
    setIcon: vi.fn((next: unknown) => {
      leaf.options.icon = next;
      return leaf;
    }),
  };
  return leaf;
};

export const makeMarkerGroup = (...markers: any[]): any => ({
  options: {},
  eachLayer: vi.fn((fn: (child: unknown) => void) => {
    for (const marker of markers) fn(marker);
  }),
});
