(() => {
  // HeatmapControl mounts after LayerControl; resolve the live instance from
  // the controls captured at mount time instead of splicing an assignment
  // into the rendered bundle.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "HeatmapControl",
  );
  if (ctrl) window.__heatmapCtrl = ctrl;
})();
