() => {
  // Snapshot selected layer + cache status + LayerApi row count.
  const m = window.__heatmapCtrl.mgr;
  return {
    selected: m.selectedLayerId,
    hasFeatures: m.cache.features !== null,
    rows: window.map.foliplus.layerApi.layerIds.length,
  };
};
