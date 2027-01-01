() => {
  // Snapshot before deleting the heatmap's own layer: what's selected, the
  // heatmap's layer id, cache status, whether the canvas is still registered
  // with LayerApi, and the total row count.
  const m = window.__heatmapCtrl.manager;
  const api = window.map.foliplus.layerApi;
  const layers = api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  return {
    selected: m.selectedLayerId,
    heatmapLayer: m.layerId,
    hasFeatures: m.cache.features !== null,
    registered: layers.some(l => l.id === m.layerId),
    rows: layers.length,
  };
};
