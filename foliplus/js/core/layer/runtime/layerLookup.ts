// core/layer/runtime/layerLookup — the map -> id -> Leaflet layer bridge.
//
// `findLayer` can only see map internals by Leaflet stamp, and a layer
// registered through `LayerAPI.createLayers` has no stamp the caller knows.
// The registry owns the id -> layer truth, so it registers one lookup per map
// here and `findLayer` asks it first. A WeakMap keyed by the map keeps it
// leak-free and per-map.
type LayerLookup = (id: string) => L.Layer | null;

const lookups = new WeakMap<L.Map, LayerLookup>();

/** Register (or replace) the one lookup for a map. Last registration wins:
 *  one map has one LayerControl. */
const registerLayerLookup = (map: L.Map, lookup: LayerLookup): void => {
  lookups.set(map, lookup);
};

/** The registered lookup for a map, if any. */
const layerLookupOf = (map: L.Map): LayerLookup | undefined => lookups.get(map);

export { layerLookupOf, registerLayerLookup };
