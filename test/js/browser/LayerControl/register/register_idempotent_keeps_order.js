fixtures => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const layers = api.createLayers({
      id: `__idem_${i}__`,
      name: `Idem${i}`,
      panes: [{ name: `__idem_g${i}__` }],
    });
    layers.mainLayer.addLayer(L.polyline(fixtures.line));
    ids.push(`__idem_${i}__`);
  }
  const orderBefore = layerList()
    .filter(l => ids.includes(l.id))
    .map(l => l.id);
  // Re-register the middle layer with same id (no layer, callback-only)
  window.__layerCtrl.mgr.registerLayer({ id: "__idem_1__", name: "Idem1" });
  const orderAfter = layerList()
    .filter(l => ids.includes(l.id))
    .map(l => l.id);
  return {
    orderBefore,
    orderAfter,
    moved: orderBefore.join(",") !== orderAfter.join(","),
  };
};
