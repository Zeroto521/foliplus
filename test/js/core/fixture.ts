import type { Layer } from "leaflet";
import { vi } from "vitest";

// Shared helpers for core unit tests.
//
// The GeoJSON readers live in the suite-wide `test/js/fixture.ts`; re-export
// them here so core tests import from a subdirectory fixture instead of
// climbing back to test/js. The map stand-in below is the shape the overlay
// registry and the panel controller both need: an `on` hook that records the
// map's unload handler, plus a way to fire it.
export {
  asDouble,
  asInvalidInput,
  loadFeature,
  loadGeoJSON,
  loadGeometry,
} from "../fixture.js";

/** The shapes core tests hand to `L.Layer` parameters: every production
 *  reader of a layer touches only `options` (pane/opacity/bounds flags),
 *  `feature` (label/field walks), `getBounds`/`getLatLng`/`getElement`
 *  probes, and `eachLayer` recursion — the exact read face, nothing wider.
 *  One narrowing lives here; surface fixtures re-export it. */
export interface LayerDouble {
  options?: Record<string, unknown>;
  feature?:
    | {
        properties?: Record<string, unknown> | null;
        geometry?: unknown;
      }
    | undefined;
  getBounds?: () => unknown;
  getLatLng?: () => unknown;
  getElement?: () => unknown;
  eachLayer?(fn: (layer: unknown) => void): void;
  id?: unknown;
  setStyle?: (style: Record<string, unknown>) => unknown;
  getRadius?: () => unknown;
  hasLayer?: (layer: unknown) => boolean;
  isLabel?: boolean;
  setOpacity?: (opacity: number) => unknown;
  _layers?: unknown;
  children?: unknown[];
  _radius?: number;
  _mRadius?: number;
  _map?: unknown;
  _shadow?: unknown;
  _eventParents?: unknown;
  element?: Element | null;
  leaves?: unknown[];
}

export const asLayer = <T extends LayerDouble>(shape: T): Layer & T =>
  shape as Layer & T;

/** A map stand-in: both the overlay registry and the panel controller only
 *  need the map's unload hook, so this hands back the handler's trigger. */
const makeUnloadMap = () => {
  let unload: () => void = () => undefined;
  const on = vi.fn((event: string, handler: () => void) => {
    if (event === "unload") unload = handler;
  });
  return {
    map: { on },
    fireUnload: () => unload(),
  };
};

export { makeUnloadMap };
