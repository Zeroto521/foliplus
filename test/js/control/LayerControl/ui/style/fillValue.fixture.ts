// test/js/control/LayerControl/ui/style/fillValue.fixture — shared stubs and factories for the fillValue aspect suites.
import { vi } from "vitest";
import { type ValueConfig } from "#core/layer/index.js";
import { DEFAULT_SCHEMES, METHOD } from "#core/value/index.js";
import { pinStyleOnHighlight } from "#control/LayerControl/ui/style/pin.js";

/** A live intent table keyed by the intent-key string, so a test can set the
 * value config and the opacity independently — the pin reads both live. */
export const intentValues: Record<string, unknown> = {};
export const setIntentValues = (next: Record<string, unknown>): void => {
  for (const key of Object.keys(intentValues)) delete intentValues[key];
  Object.assign(intentValues, next);
};
export const mockGetIntent = vi.fn(
  (_ui: unknown, _id: unknown, key: string) => intentValues[key],
);

/** Install a chroma stub that hands back a fixed color list, whatever
 *  count was requested — used to force the out-of-bounds fallback. The
 *  stub answers both palette shapes: the numeric path calls
 *  `scale().mode().colors(count)`, the categorical path calls
 *  `scale().colors(count)` directly. */
export const installChroma = (colors: string[]): void => {
  globalThis.chroma = {
    scale: () => ({
      mode: () => ({ colors: (count: number) => colors.slice(0, count) }),
      colors: (count: number) => colors.slice(0, count),
    }),
  } as never;
};

/** The pin getter registered for the n-th leaf (0-based). */
export const pinGetterOf = (n = 0): (() => Record<string, unknown> | null) =>
  (pinStyleOnHighlight as ReturnType<typeof vi.fn>).mock.calls[n][2];

export const resetFillValueFixture = (): void => {
  delete globalThis.chroma;
  setIntentValues({});
  vi.clearAllMocks();
};

/** Create a mock Leaflet layer with features for value-based fill testing. */
export const makeFeatureLayer = (
  features: Array<{ properties: Record<string, unknown> }>,
) => {
  const leaves = features.map(f => ({
    feature: { properties: f.properties, geometry: { type: "Polygon" } },
    options: { fillColor: "#3388ff", fillOpacity: 0.2, fill: true },
    getLatLngs: () => [
      [
        { lat: 0, lng: 0 },
        { lat: 1, lng: 0 },
        { lat: 0, lng: 1 },
      ],
    ],
    setStyle: vi.fn(),
    on: vi.fn(),
  }));
  return {
    eachLayer: (fn: (layer: unknown) => void) => leaves.forEach(l => fn(l)),
    leaves,
  };
};

/** Create a minimal mock LayerUI for applyValueFill. */
export const makeUI = (layer: unknown) =>
  ({
    T: (key: string) => key,
    _: (key: string) => key,
    config: { name: "LayerControl" },
    runtimeStore: { getFields: () => [{ name: "value", numeric: true }] } as any,
    c: {
      layerRegistry: new Map([["overlay1", { id: "overlay1", layer }] as any]),
      findLayer: () => layer,
      map: {
        getContainer: () => document.createElement("div"),
        on: () => undefined,
        foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
      } as any,
    },
  }) as any;

export const makeRamp = (overrides: Partial<ValueConfig> = {}): ValueConfig => ({
  field: "value",
  method: METHOD.EQUAL,
  classes: 3,
  scheme: DEFAULT_SCHEMES[0],
  ...overrides,
});
