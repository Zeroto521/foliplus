() => {
  // List all layers registered on the LayerControl API. `visible` reports
  // the user's intent via getVisibilityVerdict().intentVisible — the map membership is a
  // separate fact.
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return [];
  return layerList().map(l => ({
    id: l.id,
    visible: api.getVisibilityVerdict(l.id)?.intentVisible ?? null,
    role: l.role,
  }));
};
