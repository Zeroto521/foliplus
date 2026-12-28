// Real reload panel-open e2e: post-reload read-only probe.
// Reads the restored expanded state plus the panel/corner z-index from computed
// styles. The restore's corner-z re-price runs in a microtask after mount, so a
// jsdom style assertion cannot see it; computed style can. The bar and corner
// are the panel's own control band — exactly the ancestors `adjustPanelZIndex`
// in ui/panel/fold.ts re-prices. A missing band is a DOM structure drift and
// must fail loudly rather than hand back a null z to compare against.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl) return null;
  // Populated by the add_init_script prelude: the first painted frame, how
  // many frames passed before the control mounted, and every layer_doc
  // write since this document loaded.
  const prelude = {
    firstFrame: window.__firstFrame,
    framesBeforeMount: window.__framesBeforeMount,
    mountWrites: window.__controlStateWrites,
  };
  const panel = document.querySelector(".foliplus-layer-ctrl");
  if (!panel) return { error: "no-panel", ...prelude };
  const bar = panel.closest(".leaflet-bar");
  const corner = panel.closest(".leaflet-top, .leaflet-bottom");
  if (!bar || !corner) return { error: "no-control-band", ...prelude };
  return {
    ...prelude,
    open: panel.classList.contains("foliplus-is-expanded"),
    collapsed: panel.classList.contains("foliplus-is-collapsed"),
    panelZ: getComputedStyle(panel).zIndex,
    barZ: getComputedStyle(bar).zIndex,
    cornerZ: getComputedStyle(corner).zIndex,
  };
};
