// core/layer/runtime/capabilityContract — capability contract types and the shared cluster capability profile.
import * as CONST from "../const.js";

/** Where a layer's paint actually lives. `LayerInfoRegistry.carrierFor` builds it
 *  once at the registration edge from the flat registration fields, and it is
 *  never written again — the flat `layer` / `canvas` / `color` on `LayerInfo`
 *  are read-only snapshots of this projection, kept for the many existing read
 *  sites rather than a second, driftable source of truth. */
interface LayerCarrier {
  layer?: L.Layer | null;
  canvas?: HTMLCanvasElement | null;
  /** DOM face for a solid-color basemap (its pane canvas). */
  element?: HTMLElement | null;
  /** Third-party carrier payload for `kind: "custom"`. Opaque here — the
   *  public extension door is deferred. */
  custom?: unknown;
}

/** What a layer's surface can actually be asked to do, resolved by
 *  `LayerSurface` (which alone knows the panes it owns and the shape of its
 *  content). The object's identity is stable; its tree-backed slots are
 *  re-derived on every audit, because a capability is a projection of the
 *  current tree — not a fact frozen at registration.
 *
 *  Read-only on `LayerInfo` as a projection, never persisted: a caller-supplied
 *  `capabilities` in `RegisterLayerOpts` would let a third party claim support
 *  it does not have, and the honest-degradation contract (never silently
 *  degrade) depends on the answer being the surface's, not the caller's. */
interface LayerCapabilities {
  /** Whether the layer's tree has a write carrier for fill: areal geometry
   *  (`L.Polygon` / `L.Circle` / `L.CircleMarker` — Circle extends
   *  CircleMarker in Leaflet 1.x; `hasFillLeaf` accepts Polygon and
   *  `instanceof L.Circle`) with a `setStyle` leaf.
   *    - "native" — an areal carrier exists; `setStyle({fillColor,
   *      fillOpacity})` writes through the tree. A solid-color basemap
   *      also declares "native": the pane's paint *is* the fill.
   *    - "none"   — no areal carrier. Line-only layers (Polyline, Circle
   *      without a fill), Marker, canvas, MarkerCluster, and native setter
   *      surfaces (ImageOverlay / GridLayer) all fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `stroke`. */
  fill: "native" | "none";
  /** Whether the layer's tree has a write carrier for stroke (border):
   *    - "native" — a `setStyle` leaf exists in the tree (a Path-family
   *      member: Polygon, Polyline, Circle, CircleMarker, Rectangle). The
   *      write walks `eachLayer` and calls `setStyle` per leaf.
   *    - "none"   — no `setStyle` leaf. Marker (Icon, divIcon) and every
   *      non-vector surface (canvas, color basemap, MarkerCluster, native
   *      ImageOverlay / GridLayer) have no vector stroke axis.
   *
   *  Probe-derived and re-read on each audit (`refreshCapabilities`).
   *  Deliberately NOT part of the face identity: a tree change updates the
   *  projection instead of rebuilding the surface, so a degraded capability
   *  can recover on a later audit. */
  stroke: "native" | "none";
  /** Whether the layer's tree has a write carrier for size — a fixed pixel
   *  radius:
   *    - "native" — a `getRadius` leaf with a numeric `_radius` exists
   *      (`L.CircleMarker`). The write walks `eachLayer` and calls `setRadius`
   *      per leaf.
   *    - "none"   — no pixel-radius leaf. `L.Circle` is excluded on purpose:
   *      its radius is in metres (`_mRadius`), so one shared px row could not
   *      write both without inventing a unit for one of them. Polyline,
   *      Marker, canvas, MarkerCluster, the color basemap and the native
   *      setter surfaces (ImageOverlay / GridLayer) also fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `stroke` /
   *  `fill`. */
  size: "native" | "none";
  /** Whether the layer's tree has a write carrier for marker icons:
   *    - "native" — any leaf owns a runtime `setIcon` (a Marker with its
   *      default icon). The write walks `eachLayer` and calls `setIcon` per
   *      leaf.
   *    - "none"   — no `setIcon` leaf. Vector paths, canvas, MarkerCluster
   *      (cluster bubbles live in the shared markerPane and never enter
   *      eachLayer), native setter surfaces (ImageOverlay / GridLayer) and
   *      the color basemap all fall out.
   *
   *  Probe-derived and re-read on each audit (`refreshCapabilities`) — same
   *  contract as `stroke` / `fill`. */
  icon: "native" | "none";
  /** Whether the layer's tree has a marker-color carrier (awesome-markers):
   *    - "native" — any leaf owns a runtime `setIcon` whose authored icon
   *      can paint a glyph (a div-based authored icon). The write walks
   *      `eachLayer` and re-derives the icon with the user's color.
   *    - "none"   — no awesome-markers carrier. A plain divIcon / iconUrl,
   *      vector paths, canvas, MarkerCluster and the color basemap fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `icon`. */
  iconColor: "native" | "none";
  /** Whether the layer's tree has a chassis-color carrier (awesome-markers
   *  sprite preset):
   *    - "native" — any leaf owns a runtime `setIcon` whose authored icon
   *      declares a `markerColor` option (an AwesomeMarkers). The write
   *      re-derives the icon's chassis class with the user's preset.
   *    - "none"   — no awesome-markers chassis. A bare divIcon / L.Icon.Default
   *      img / iconUrl marker, vector paths, canvas and MarkerCluster fall out.
   *
   *  Probe-derived and re-read on each audit — same contract as `icon`. */
  markerColor: "native" | "none";
  /** How the layer's opacity is written:
   *    - "native" — the layer owns its own setter (`ImageOverlay.setOpacity`,
   *      `TileLayer.options.opacity`). Immediate and correct; the UI reads/writes
   *      the layer's option, not a pane.
   *    - "pane"   — we own a pane (or canvas face) for this layer. Vector
   *      children take one CSS write on the pane; self-drawn canvases bake
   *      layerAlpha into their draws (R11, `#core/layer/canvasAlpha.js`) so a large
   *      canvas does not force a GPU composite buffer. The tier still reports
   *      `"pane"` — a `"baked"`/`"redraw"` mechanism tier belongs to a separate
   *      capabilities concern.
   *    - "none"   — no honest carrier exists. MarkerCluster's cluster icons stay
   *      in the shared `markerPane` where `eachLayer` cannot reach them, so a
   *      pane write would fade the individual markers but not the cluster —
   *      half the layer. The UI then hides the opacity control rather than
   *      offering a knob that lies. */
  opacity: "native" | "pane" | "none";
  /** Whether zoom-range visibility is honored:
   *    - "native" — the layer's own `options.minZoom`/`maxZoom` (GridLayer).
   *    - "pane"   — we hide the pane (or skip drawing it).
   *    - "none"   — no honest carrier. A future surface type will supply this
   *      basemap once it is promoted to a real surface; today that layer is not
   *      in the registry at all, so no placeholder is emitted. */
  zoomRange: "native" | "pane" | "none";
  /** How the layer's visibility is written:
   *    - "native" — the layer is a real `L.Layer`; map membership
   *      (`map.addLayer` / `removeLayer`) is the carrier. MarkerCluster is an
   *      `L.Layer` too, so it routes here — the `kind: "cluster"` branch in
   *      `CLUSTER_CAPABILITIES` only takes over opacity / zoomRange
   *      / bounds, not visibility.
   *    - "pane"   — the surface paints into a canvas element we own (createCanvas
   *      for heatmap/measure, createColor for the solid-color basemap's face);
   *      the `HIDDEN` class on that element is the carrier. One CSS write, no
   *      callback.
   *    - "none"   — no honest carrier exists; the UI hides the checkbox rather
   *      than offering one that lies. Today no materialized surface reaches
   *      here; declared so a future shape that cannot carry visibility can say
   *      so without another union change. */
  visibility: "native" | "pane" | "none";
  /** Whether the layer can host a label (label) pane:
   *    - "pane" — the registration edge declared a `role: "label"`
   *      PaneSpec (its features expose labelable `feature.properties`) and
   *      LayerSurface materializes that pane with the rest of the face, so
   *      the style panel's Label group is honest to render.
   *    - "none" — no labelable content (base tiles, canvas / color surfaces,
   *      shapes without properties): no pane, no row.
   *
   *  Declared, not probed in `detectCapabilities`: the probe lives at the
   *  declaration edge (`LayerController.surfaceFor`), so the capability and
   *  the pane itself are one fact and can never disagree — and a
   *  re-registration whose tree gained or lost labelable content re-probes
   *  there, changing the declared specs, which rebuilds the surface through
   *  `matches` — the declaration changed, not merely a capability. */
  label: "pane" | "none";
  /** Whether the surface can be z-reordered by our own mechanism. Today every
   *  materialized surface can; the field is declared so a later carrier that
   *  cannot (a plugin that owns its own z) can say so without another shape
   *  change. */
  relocatable: boolean;
  /** Whether the surface exposes a geographic-bounds provider the UI can use
   *  to focus it. A static declaration, not a probe: `getBounds()` on a
   *  live layer may still throw or answer empty until the layer is attached,
   *  and a probe that runs before addLayer would have to swallow that. The
   *  UI reads this to disable focus for layers that never had a provider
   *  (MarkerCluster, third-party groups, canvas surfaces without a getBounds
   *  provider) instead of letting the user click and hit a
   *  silent no-op. `false` does not mean "the provider lies": it means
   *  "no honest carrier to ask". */
  bounds: boolean;
}

/** Every carrier question one visit to the tree answers, so a caller that wants
 *  them all pays one walk instead of one per question.
 *
 *  `LayerSurface.matches` used to ask for `stroke`, `fill`, `size` and the
 *  migratable audit as four separate walks, and `enforceOrder` calls `matches`
 *  once per registered layer — a single row move re-traversed every leaf on the
 *  map four times. The recognizers are independent, so collecting their answers
 *  in one visit is the same answer the four walks gave, at the cost of the most
 *  expensive one alone. Each answer is computed exactly as its one-question
 *  probe computes it: same recognizer, same guarded read, same throw behaviour.
 *  The three booleans stop consulting their recognizer once answered; the audit
 *  needs the full visit either way, which is the floor the four walks shared. */
interface LayerCarrierProbe {
  /** Any leaf owns a runtime `setStyle` — the stroke carrier. */
  stroke: "native" | "none";
  /** Any leaf is an areal fill carrier — see `isArealStyleLeaf`. */
  fill: "native" | "none";
  /** Any leaf owns a pixel radius — the size carrier. */
  size: "native" | "none";
  /** Any leaf owns a runtime `setIcon` — the marker icon carrier. */
  icon: "native" | "none";
  /** Any leaf is an awesome-markers carrier (setIcon + div-based authored icon). */
  iconColor: "native" | "none";
  /** Any leaf is a chassis-color carrier: a runtime setIcon whose authored
   *  icon is a div-based AwesomeMarkers (declares a markerColor option). A
   *  bare divIcon / L.Icon.Default img answers "none" — the chassis is the
   *  sprite background, not a paintable glyph face. */
  markerColor: "native" | "none";
  /** The full-tree migratable audit: "mixed" is the degrade signal. */
  migratable: "ok" | "mixed" | "empty";
}

/** Honest capability profile for `kind: "cluster"`. Named so the UI and the
 *  regression suite share one answer: cluster icons live in the shared
 *  `markerPane` (opacity/zoomRange/bounds have no honest carrier), but the
 *  group itself is an `L.Layer` so visibility is still map membership. */

const CLUSTER_CAPABILITIES: Omit<LayerCapabilities, "label"> = {
  fill: CONST.CAP_TIER.NONE,
  stroke: CONST.CAP_TIER.NONE,
  size: CONST.CAP_TIER.NONE,
  // Icon is "none" for the same reason opacity is: cluster bubbles live in
  // the shared `markerPane` and never enter `eachLayer`, so a per-leaf
  // `setIcon` write would change the individual markers but not the cluster
  // bubbles — half the layer. Do not "fix" this to "native".
  icon: CONST.CAP_TIER.NONE,
  iconColor: CONST.CAP_TIER.NONE,
  markerColor: CONST.CAP_TIER.NONE,
  opacity: CONST.CAP_TIER.NONE,
  zoomRange: CONST.CAP_TIER.NONE,
  visibility: CONST.CAP_TIER.NATIVE,
  relocatable: false,
  bounds: false,
};

export { CLUSTER_CAPABILITIES };
export type { LayerCarrier, LayerCapabilities, LayerCarrierProbe };
