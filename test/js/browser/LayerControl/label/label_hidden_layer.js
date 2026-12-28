fixtures => {
  const ctrl = window.__layerCtrl;
  const mgr = ctrl && ctrl.mgr.label;
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!mgr || !api) return null;

  const g = api.createLayers({
    id: "__vis__",
    name: "Vis",
    panes: [{ name: "__vis_pane__" }],
  });
  for (const f of fixtures.points.features) {
    const m = L.marker([f.geometry.coordinates[1], f.geometry.coordinates[0]]);
    m.feature = { properties: f.properties };
    g.mainLayer.addLayer(m);
  }
  mgr.setConfig("__vis__", { is_shown: true, field: "name", format: "auto" });
  mgr.renderLabels("__vis__");

  const count = () => {
    const canvas = document.querySelector(".foliplus-label-canvas");
    if (!canvas) return 0;
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
    return n;
  };
  const frame = () =>
    new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  return (async () => {
    await frame();
    const before = count();
    // Hide through the intent API (dispatch -> dispatchStateOp -> map.removeLayer
    // + LAYER_SHOWN_CHANGED) rather than raw map.removeLayer: the label manager
    // reads LAYER_SHOWN_CHANGED, not the native `layerremove`, so a direct map call
    // would not reach it. The panel checkbox goes through the same path.
    api.dispatch({ kind: "visibility", id: "__vis__", visible: false });
    await frame();
    const hidden = count();
    api.dispatch({ kind: "visibility", id: "__vis__", visible: true });
    await frame();
    return { before, hidden, shown: count() };
  })();
};
