(() => {
  // Resolve the mounted HeatmapControl from the controls captured by
  // _capture_controls.js. The bundle variable is minified, so the instance is
  // found by CONFIG.name instead of splicing an assignment into the source.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "HeatmapControl",
  );
  if (ctrl) window.__heatmapCtrl = ctrl;
})();
