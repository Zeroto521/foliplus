// control/LayerControl/ui/teardown — panel teardown and listener cleanup
// LayerControl UI — Mutual-exclusion overlay teardown.
import type { LayerUI } from "./surface.js";
import { EVENTS } from "#core/event/index.js";

/**
 * Tear down every surface that competes for the same spot: the map's own
 * popup, the overflow menu, the two floating panels, the inline rename input,
 * and the map-wide focus spotlight. Focus counts as an overlay — it is a
 * full-screen map state, so opening a panel must release it, and focusing a
 * layer must drop the panels.
 *
 * The popup is Leaflet's, not foliplus's, and it has two shapes: `map._popup`
 * (a map-level popup, closed by `map.closePopup()`) and layer-bound popups —
 * folium's GeoJsonPopup binds onto each sublayer via `parent.bindPopup`, so
 * `closePopup()` alone misses them. A feature-bound popup sat on top of the
 * focus spotlight because no panel opener ever saw it; clearing both shapes
 * here lifts the contract from "foliplus surfaces are mutually exclusive" to
 * "one map overlay at a time".
 *
 * Called by every entry that opens one of these surfaces, after its own guards
 * have passed — a rejected call must not clear what the user left open — so the
 * "close whatever else is open" list lives here rather than as a per-caller
 * hand-written list (which is how focus-layer slipped out of the set: it was
 * a map state, not a floating panel, so no openAttrsPanel saw it).
 *
 * The close flags stay per-caller and are not normalized: the menu returns
 * focus to the row (a cursor parked on <body> makes Escape unreachable), the
 * panels do not, and a rename commits rather than cancels.
 *
 * Focus is torn down silently — this is a state change triggered by opening
 * something else, not a user action, so no hint. `cancelFocus` keeps its
 * "focus cancelled" hint for the Escape path only.
 *
 * Folium's surfaces are event-driven: `bindLayerEvents` subscribes CONTROL_OVERLAY_CLEAR
 * to the state machine's one close entry (overlayPanel/openSurface.ts), which
 * tears down whichever surface is open; the focus spotlight keeps its own
 * subscription because focus is a map state, not one of those surfaces.
 * The Leaflet-native sweep (popups + hover tooltips) stays here because
 * Leaflet's own overlays are not foliplus overlays and have no subscribe-able
 * surface of their own. Tooltips get the same treatment as popups: hover-out
 * would hide one, but focus's visibility rule is scoped to the focus class,
 * so a tooltip that survives the sweep would come back to life on hover-out.
 */
const closeOverlays = (ui: LayerUI): void => {
  // The map's own popup, cleared with the foliplus surfaces: it is Leaflet's,
  // so no panel opener ever saw it. No-op when nothing is open.
  ui.c.map.closePopup();
  // A folium GeoJsonPopup binds onto each sublayer (parent.bindPopup in the
  // GeoJson template), not onto map._popup — closePopup above only reaches
  // map-level popups. Sweep the layers so feature-bound popups close too.
  ui.c.map.eachLayer(layer => layer.closePopup?.());
  // Sublayer-bound popups outlive both map-level calls (the factory-bound
  // popup is not the one closePopup tracks, and eachLayer stops at top-level
  // layers). A recursive closePopup over the layer tree was tried and failed
  // in the browser test — the sublayer popup factory is unreachable through
  // Layer.closePopup. DOM sweep is the only measured-effective fallback.
  // Hover tooltips get the same treatment: a residual tooltip at focus time
  // would reappear on hover-out because visibility:hidden only applies while
  // the focus class is on, so clear them before focus activates.
  document.querySelectorAll(".leaflet-popup").forEach(el => el.remove());
  document.querySelectorAll(".leaflet-tooltip").forEach(el => el.remove());
  // The state machine closes the one foliplus surface that may be open
  // (overlayPanel/openSurface.ts); the focus spotlight still has its own
  // subscription. The caller of closeOverlays is about to open a surface — the
  // close is a no-op when nothing is open.
  // Settled before the opener stores its state, so a subscriber that re-enters
  // cannot observe a half-open surface.
  // The producer owns the core origin; a close signal carries no source of
  // its own, and subscribers decide by event name, not by who cleared.
  ui.eventProducer?.produce(EVENTS.CONTROL_OVERLAY_CLEAR);
};

/** Anchor-teardown contract (cross-panel): a floating panel is anchored to a
 *  layer id. Both LAYER_RETIRED (the id left the registry through the generic
 *  teardown, id stays registerable) and LAYER_DELETED (the user cleared a
 *  component-owned layer, id stays registerable for the next draw) mean the
 *  anchor's data is going away, so every panel anchored to that id must close
 *  — the panel's row is about to disappear, and a panel left pointing at a
 *  gone layer id would write into the void.
 *
 *  One table for all five surfaces (filter / style / attrs / rename / menu):
 *  each panel calls this helper instead of hand-rolling its own event
 *  subscription, so the "which events close a panel" decision lives here
 *  alone. Returns the combined unsubscribe.
 */
const subscribeLayerTearDown = (
  ui: LayerUI,
  layerId: string,
  close: () => void,
): (() => void) => {
  const onTorn = ({ id }: { id: string }): void => {
    if (id === layerId) close();
  };
  const unsubs = [
    ui.events.on(EVENTS.LAYER_RETIRED, onTorn),
    ui.events.on(EVENTS.LAYER_DELETED, onTorn),
  ];
  return () => unsubs.forEach(off => off());
};

export { closeOverlays, subscribeLayerTearDown };
