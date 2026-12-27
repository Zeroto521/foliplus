() => {
  // Hide every TileLayer through the LayerAPI intent (the export must not
  // paint opaque basemap tiles over the marker being asserted on).
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  const TILE = window.foliplus?.core?.layer?.LAYER_KIND?.TILE ?? "tile";
  if (!api) return { error: "no LayerAPI" };
  let hidden = 0;
  for (const li of [...layerList()]) {
    if (li.carrierKind === TILE) {
      api.dispatch({ kind: "visibility", id: li.id, visible: false });
      hidden++;
    }
  }
  return { hidden };
};
