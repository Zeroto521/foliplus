fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const mg = api.createLayers({
    id: "__test_unreg__",
    name: "UnregTest",
    panes: [{ name: "__test_unreg_graph__" }],
  });
  mg.mainLayer.addLayer(L.polyline(fixtures.line));
  const before = mg.isRegistered;
  mg.clearLayers();
  const after = mg.isRegistered;
  return { before, after };
};
