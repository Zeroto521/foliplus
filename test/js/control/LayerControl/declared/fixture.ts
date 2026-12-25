// test/js/control/LayerControl/declared/fixture — shared stubs for the declared-reader suites.

/** A linked carrier carrying a foliplus declaration. Fresh object per test: the
 *  reader caches per layer object, the way a folium layer's options are final
 *  once it exists. */
export const layerWith = (foliplus: unknown) => ({ options: { foliplus } }) as never;
