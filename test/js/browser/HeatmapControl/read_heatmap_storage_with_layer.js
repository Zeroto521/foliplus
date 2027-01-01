() => {
  // Snapshot after deleteLayer + flush: whether the heatmap is still selected,
  // cache cleared, LayerApi row count, and the persisted record contents.
  const m = window.__heatmapCtrl.manager;
  const key = Object.keys(localStorage).find(x => x.startsWith("foliplus_heatmap_"));
  const stored = key ? JSON.parse(localStorage.getItem(key)) : null;
  const rec = stored && stored.data ? stored.data : stored;
  return {
    selected: m.selectedLayerId,
    hasFeatures: m.cache.features !== null,
    rows: window.map.foliplus.layerApi.layerIds.length,
    recordPresent: rec !== null,
    storedLayerId: rec ? rec.layerId : "__no_record__",
  };
};
