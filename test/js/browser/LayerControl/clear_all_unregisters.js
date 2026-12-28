fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test_clear__",
    name: "ClearTest",
    panes: [{ name: "__test_clear_graph__" }],
  });
  layers.mainLayer.addLayer(L.polyline(fixtures.line));
  const beforeRegistered = layers.isRegistered;
  layers.clearLayers();
  const afterRegistered = layers.isRegistered;
  return { beforeRegistered, afterRegistered };
};
