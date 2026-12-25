// test/js/control/LayerControl/ui/style/icon.fixture — shared marker stubs
// for the style aspect suites (icon / iconColor / markerColor).
//
// This is the style-aspect variant, not the core markerIcon fixture: the
// leaf carries `feature.properties` (the props the dimension reads) beside
// the runtime `setIcon` duck-type, and `setIcon` replaces `options.icon`
// in place and returns the leaf. Suites that need only an icon-only leaf
// without properties belong to the core fixture instead.
import { vi } from "vitest";

/** A marker leaf: `feature.properties` + `options.icon` with an in-place
 *  `setIcon` writer (the duck-type the capability probe keys on). */
export const makeMarker = (
  props: Record<string, unknown> = {},
  icon?: unknown,
): any => {
  const leaf: any = {
    feature: { properties: props },
    options: { icon },
    setIcon: vi.fn((next: unknown) => {
      leaf.options.icon = next;
      return leaf;
    }),
  };
  return leaf;
};

/** A marker group iterating its children through `eachLayer`. */
export const makeMarkerGroup = (...markers: any[]): any => ({
  options: {},
  eachLayer: vi.fn((fn: (child: unknown) => void) => {
    for (const marker of markers) fn(marker);
  }),
});
