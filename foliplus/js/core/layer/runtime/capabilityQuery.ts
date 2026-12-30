// core/layer/runtime/capabilityQuery — map/Leaflet lookups and layer-kind derivation.
import * as CONST from "../const.js";
import type { LayerKind } from "../model/type.js";
import { layerLookupOf } from "./layerLookup.js";
import { hasTopClusterLevel, internalLayers } from "#core/leafletAdapter.js";

const findLayer = (map: L.Map, id: string): L.Layer | null => {
  // The registry's answer is authoritative: a layer registered through
  // createLayers has an id but no discoverable Leaflet stamp. The stamp and
  // window fallbacks stay for registration-time and global lookups.
  const looked = layerLookupOf(map)?.(id);
  if (looked) return looked;
  if (typeof window === "undefined") return null;
  return (internalLayers(map)?.[id] ??
    Reflect.get(window, id) ??
    null) as L.Layer | null;
};

/**
 * Build a predicate matching leaves whose `options.pane` is one of `panes`.
 * Used as a map-interaction suspension skip so a component can keep its own
 * layers interactive (e.g. edit mode's measurements) while suspending every
 * other layer. The pane list is supplied by the caller, keeping this helper
 * component-agnostic.
 */
const makeLayerInPanes = (panes: readonly string[]): ((leaf: L.Layer) => boolean) => {
  return (leaf: L.Layer) => {
    const opts = leaf.options as { pane?: string } | undefined;
    return !!opts?.pane && panes.includes(opts.pane);
  };
};

/** Whether the layer actually paints at the map's current zoom.
 *
 *  `GridLayer._setView` sets `_tileZoom = undefined` when the zoom falls
 *  outside the layer's own `options.minZoom/maxZoom`, so it builds no tile —
 *  yet `map.hasLayer()` still reports true. Consumers answering "is this
 *  layer visible?" must fold both facts in, or they name a layer the screen
 *  does not show. Layers without `minZoom/maxZoom` skip the range check.
 *
 *  Scope: Leaflet only applies the min/max zoom gate to **GridLayer**
 *  descendants (TileLayer, WMS, ImageOverlay, etc.). `L.Path` / `L.Marker`
 *  and other vector layers declare `maxZoom` but still render at any zoom —
 *  using this predicate for them would produce false negatives (e.g. labels
 *  vanishing at zoom levels where the vector layer is clearly on screen).
 *  Callers must be in a tile-layer context.
 */
const isPaintedAtZoom = (map: L.Map, layer: L.Layer | null | undefined): boolean => {
  if (!layer || !map.hasLayer(layer)) return false;
  const opts = (layer.options ?? {}) as { minZoom?: number; maxZoom?: number };
  const z = map.getZoom();
  if (typeof opts.minZoom === "number" && z < opts.minZoom) return false;
  if (typeof opts.maxZoom === "number" && z > opts.maxZoom) return false;
  return true;
};

/** The MarkerCluster plugin's group — **kind derivation only**. Capability
 *  dispatch goes through `kind: "cluster"` + `CLUSTER_CAPABILITIES`, not
 *  through this probe; callers should declare `kind: "cluster"`.
 *
 *  Two tells: the plugin attaches the level marker (read through the leaflet
 *  adapter's `hasTopClusterLevel`), and (when loaded) the group is an
 *  `L.MarkerClusterGroup`. Why the honest tier drops opacity:
 *  `eachLayer` reaches the individual markers, but the cluster icons live in
 *  the shared `markerPane` and never enter `eachLayer` — a pane write would
 *  fade the leaves and not the clusters (half the layer). */

const isMarkerCluster = (layer: L.Layer): boolean => {
  const ctor = (window.L as { MarkerClusterGroup?: unknown })?.MarkerClusterGroup;
  if (
    typeof ctor === "function" &&
    layer instanceof (ctor as new (...args: never[]) => unknown)
  ) {
    return true;
  }
  return hasTopClusterLevel(layer);
};

/** Whether the layer is a tile-family GridLayer (TileLayer is a subclass). */

const isTileFamily = (layer: L.Layer): boolean =>
  typeof L.GridLayer !== "undefined" && layer instanceof L.GridLayer;

/** The inputs kind derivation reads; `kind` is the caller's declaration and
 *  wins before the table is consulted. */
type KindDerivationInput = {
  kind?: LayerKind;
  color?: string | null;
  custom?: unknown;
  hasCanvas?: boolean;
  layer?: L.Layer | null;
};

/** One derivation source, highest priority first: when the caller declares no
 *  kind, the first row whose `matches` answers wins. The order is the contract
 *  (color carrier > custom payload > canvas > Leaflet family probes), so a new
 *  source is one row here - never a second if in deriveLayerKind. */
const KIND_DERIVATIONS = [
  {
    kind: CONST.LAYER_KIND.SOLID,
    matches: (input: KindDerivationInput) => input.color != null,
  },
  {
    kind: CONST.LAYER_KIND.CUSTOM,
    matches: (input: KindDerivationInput) => input.custom !== undefined,
  },
  {
    kind: CONST.LAYER_KIND.CANVAS,
    matches: (input: KindDerivationInput) => Boolean(input.hasCanvas) && !input.layer,
  },
  {
    kind: CONST.LAYER_KIND.CLUSTER,
    matches: (input: KindDerivationInput) =>
      input.layer != null && isMarkerCluster(input.layer),
  },
  {
    kind: CONST.LAYER_KIND.TILE,
    matches: (input: KindDerivationInput) =>
      input.layer != null && isTileFamily(input.layer),
  },
] as const satisfies readonly {
  kind: LayerKind;
  matches: (input: KindDerivationInput) => boolean;
}[];

/** The one kind no row derives: the documented fallback. The conditional is
 *  never unless vector is the ONLY remaining kind, so a removed row or a new
 *  LAYER_KIND is a type error instead of a silently masked gap. The leading
 *  `never` arm is what keeps a row from deriving the fallback itself: with such
 *  a row the exclusion empties to `never`, and `[never] extends [VECTOR]` would
 *  otherwise be true. */
type OnlyUnderivedKind =
  Exclude<LayerKind, (typeof KIND_DERIVATIONS)[number]["kind"]> extends infer R
    ? [R] extends [never]
      ? never
      : [R] extends [typeof CONST.LAYER_KIND.VECTOR]
        ? typeof CONST.LAYER_KIND.VECTOR
        : never
    : never;
const FALLBACK_KIND: OnlyUnderivedKind = CONST.LAYER_KIND.VECTOR;

/** Derive `kind` when the caller did not declare one.
 *
 *  `tile | vector` comes from the Leaflet layer family (GridLayer/TileLayer vs
 *  Path/Marker/LayerGroup) - the same probe family as capabilities. MarkerCluster
 *  may derive `"cluster"` so a folium plugin group still lands in the honest
 *  capability tier; callers should declare `kind: "cluster"` explicitly.
 *
 *  The fallback is vector, not custom: no layer and no explicit non-layer
 *  carrier is a pending Leaflet-layer registration (folium script-stream), and
 *  "custom" would hide the entry from `hasUnresolvedLayers`. */
const deriveLayerKind = (opts: KindDerivationInput): LayerKind =>
  opts.kind ?? KIND_DERIVATIONS.find(row => row.matches(opts))?.kind ?? FALLBACK_KIND;

export { deriveLayerKind, findLayer, makeLayerInPanes, isPaintedAtZoom };
