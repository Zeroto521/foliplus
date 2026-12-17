() => {
  // Hide every TileLayer through the LayerAPI intent (the export must not
  // paint opaque basemap tiles over the marker being asserted on).
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return { error: "no LayerAPI" };
  let hidden = 0;
  for (const li of [...layerList()]) {
    if (li.kind === "tile") {
      api.setVisible(li.id, false);
      hidden++;
    }
  }
  return { hidden };
};
