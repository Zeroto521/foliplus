() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  const ids = layerList().map(l => l.id);
  return { count: ids.length, ids };
};
