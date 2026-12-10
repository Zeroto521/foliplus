fixtures => {
  const ctrl = window.__layerCtrl;
  const mgr = ctrl && ctrl.mgr;
  const api = window.map && window.map.foliplus && window.map.foliplus.LayerAPI;
  const ui = mgr && mgr.ui;
  if (!api || !mgr || !ui || !ui.uiContainer) return null;
  const ID = "__agg_filter__";
  const layer = L.layerGroup([L.polygon(fixtures.poly), L.polygon(fixtures.poly2)]);
  layer.eachLayer(leaf => {
    leaf.feature = { properties: { value: 1 } };
  });
  window[ID] = layer;
  window.__layerCtrl.mgr.registerLayer({ id: ID, name: "Agg Filter", layer });
  const read = () => {
    const item = ui.uiContainer.querySelector('[data-layer-id="' + ID + '"]');
    const col = item && item.querySelector(".foliplus-layer-count");
    return {
      text: col ? col.textContent.trim() : null,
      filtered: Boolean(col && col.classList.contains("foliplus-layer-count-filtered")),
      count: api.getFeatureCount ? api.getFeatureCount(ID) : null,
    };
  };
  const before = read();
  const version0 = ui.panelVersion;
  mgr.setLayerFilter(ID, {
    kind: "atom",
    field: "value",
    op: "between",
    range: [2, 5],
  });
  const after = read();
  const version1 = ui.panelVersion;
  api.unregisterLayer(ID);
  delete window[ID];
  return { before, after, versionDelta: version1 - version0 };
};
