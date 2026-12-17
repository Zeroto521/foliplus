() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  // Register a layer
  const fg = L.featureGroup();
  window.__layerCtrl.mgr.registerLayer({
    id: "__test_reentry__",
    name: "ReEntry",
    layer: fg,
  });
  // Simulate uncheck: unregister (as if user toggled the layer off)
  api.unregisterLayer("__test_reentry__");
  // Re-register (simulating MeasureControl tool re-activation)
  window.__layerCtrl.mgr.registerLayer({
    id: "__test_reentry__",
    name: "ReEntry",
    layer: fg,
  });
  const found = layerList().some(l => l.id === "__test_reentry__");
  return { found };
};
