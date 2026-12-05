// Real reload panel-open e2e: post-reload read-only probe.
// Reads the restored expanded state plus the panel/corner z-index from computed
// styles. The restore's corner-z re-price runs in a microtask after mount, so a
// jsdom style assertion cannot see it; computed style can.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl) return null;
  const panel = document.querySelector(".foliplus-layer-ctrl");
  if (!panel) return { error: "no-panel" };
  const bar = panel.closest(".leaflet-bar");
  const corner = panel.closest(".leaflet-top, .leaflet-bottom");
  return {
    open: panel.classList.contains("foliplus-is-expanded"),
    collapsed: panel.classList.contains("foliplus-is-collapsed"),
    panelZ: getComputedStyle(panel).zIndex,
    barZ: bar ? getComputedStyle(bar).zIndex : null,
    cornerZ: corner ? getComputedStyle(corner).zIndex : null,
    // Populated by the add_init_script prelude: the first painted frame, how
    // many frames passed before the control mounted, and every control_state
    // write since this document loaded.
    firstFrame: window.__firstFrame,
    framesBeforeMount: window.__framesBeforeMount,
    mountWrites: window.__controlStateWrites,
  };
};
