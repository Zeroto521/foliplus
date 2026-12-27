fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test_unreg__",
    name: "UnregTest",
    panes: [{ name: "__test_unreg_graph__" }],
  });
  layers.mainLayer.addLayer(L.polyline(fixtures.line));
  const before = layers.isRegistered;
  layers.clearLayers();
  const after = layers.isRegistered;
  return { before, after };
};
