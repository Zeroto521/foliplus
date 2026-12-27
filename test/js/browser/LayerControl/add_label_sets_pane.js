fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test_label__",
    name: "LabelTest",
    panes: [{ name: "__test_label_graph__" }, { name: "__test_label_pane__" }],
  });
  const mkr = L.marker(fixtures.point);
  // Use the public API with an explicit pane name → the wrapper then routes
  // the marker into the sub-layer matching that pane (not the base).
  layers.addLayer(mkr, "__test_label_pane__");
  return { pane: mkr.options.pane, registered: layers.isRegistered };
};
