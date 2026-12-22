(() => {
  // LayerControl mounts unconditionally in its entry IIFE; resolve the live
  // instance from the controls captured by capture_controls.js instead of
  // prepending an assignment to the bundle source.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "LayerControl",
  );
  if (ctrl) window.__layerCtrl = ctrl;
})();
