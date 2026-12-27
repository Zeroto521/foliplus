() => {
  // Delete the heatmap's own layer via LayerAPI and report how many rows
  // were actually removed.
  const m = window.__heatmapCtrl.mgr;
  const before = window.map.foliplus.layerApi.layerIds.length;
  window.map.foliplus.layerApi.deleteLayer(m.layerId);
  return before - window.map.foliplus.layerApi.layerIds.length;
};
