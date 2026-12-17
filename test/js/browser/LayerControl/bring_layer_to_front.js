() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  // Find the second layer (B) and bring it to front
  const idxB = layerList().findIndex(l => l.name === "B");
  if (idxB <= 0) return null;
  const idB = layerList()[idxB].id;
  api.bringLayerToFront(idB);
  // After bringLayerToFront, B should be at index 0
  const newIdx = layerList().findIndex(l => l.name === "B");
  return { initialIdx: idxB, newIdx };
};
