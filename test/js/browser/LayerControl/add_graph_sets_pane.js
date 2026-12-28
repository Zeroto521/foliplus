fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test_pane__",
    name: "PaneTest",
    panes: [{ name: "__pane_test_graph__" }, { name: "__pane_test_label__" }],
  });
  const poly = L.polyline(fixtures.line);
  layers.mainLayer.addLayer(poly);
  return {
    pane: poly.options.pane,
    hasRenderer: !!poly._renderer,
    registered: layers.isRegistered,
  };
};
