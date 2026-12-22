() => {
  // Resolve the heatmap controls captured at mount time. The first one stays
  // `window.__heatmapCtrl` for the existing probes; the full list lets the
  // multiplicity test assert that both IIFEs were actually captured.
  const controls = (window.__allCtrls || []).filter(
    c => c && c.config && c.config.name === "HeatmapControl",
  );
  window.__heatmapCtrls = controls;
  window.__heatmapCtrl = controls[0];
  return controls.length;
};
