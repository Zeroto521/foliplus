fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test_marker_pane__",
    name: "MarkerPane",
    panes: [{ name: "__test_marker_pane_graph__" }],
  });
  const mkr = L.marker(fixtures.point);
  layers.mainLayer.addLayer(mkr);
  return { pane: mkr.options.pane };
};
