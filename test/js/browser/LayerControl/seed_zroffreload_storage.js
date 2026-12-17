// Seed localStorage with a zoomRange state entry for 'ZROffReload' so the
// reload-replay path has something to restore. Throws when the layer is
// missing so the caller can distinguish "state not written" from "layer
// not found".
() => {
  const el = document.querySelector(".leaflet-container");
  const map = (el && window[el.id]) || window.map;
  const api = map.foliplus && map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  const layer = layerList().find(l => l.name === "ZROffReload");
  const id = layer ? layer.id : null;
  if (!id) throw new Error("ZROffReload not found in registry");
  const key = `foliplus_layer_doc_${el.id}`;
  const record = JSON.parse(localStorage.getItem(key) || "{}");
  record.version = 1;
  record.intent = record.intent || {};
  record.intent.layers = record.intent.layers || {};
  record.intent.layers[id] = {
    zoomRange: [3, 12],
    overrides: ["zoomRange"],
  };
  localStorage.setItem(key, JSON.stringify(record));
  return id;
};
