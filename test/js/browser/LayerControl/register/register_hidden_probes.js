() => {
  // Register two overlay layers through the same path a third-party component
  // would use -- its own constructor runs after the LayerControl IIFE has
  // attached its panel, so registerLayer lands while `ui` already exists.
  const api = window.map?.foliplus?.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  window.__layerCtrl.mgr.registerLayer({
    id: "__probeA__",
    name: "Probe A",
    layer: L.featureGroup(),
  });
  window.__layerCtrl.mgr.registerLayer({
    id: "__probeB__",
    name: "Probe B",
    layer: L.featureGroup(),
  });
  return { registered: layerList().filter(l => l.id.startsWith("__probe")).length };
};
