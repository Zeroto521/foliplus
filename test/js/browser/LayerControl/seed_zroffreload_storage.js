// Seed localStorage with a zoomRange state entry for 'ZROffReload' so the
// reload-replay path has something to restore. Throws when the layer is
// missing so the caller can distinguish "state not written" from "layer
// not found".
() => {
  const el = document.querySelector(".leaflet-container");
  const map = (el && window[el.id]) || window.map;
  const api = map.foliplus && map.foliplus.LayerAPI;
  const layer = api.layers.find(l => l.name === "ZROffReload");
  const id = layer ? layer.id : null;
  if (!id) throw new Error("ZROffReload not found in registry");
  const key = `foliplus_layer_state_${el.id}`;
  // Current envelope only — the reader migrates nothing and drops a flat
  // record. The version mirrors RECORD_VERSION in
  // foliplus/js/control/LayerControl/persistence.ts.
  const previous = JSON.parse(localStorage.getItem(key) || "null");
  const data = previous?.data ?? {
    order: null,
    foldedRoles: [],
    renamedNames: {},
    layers: {},
  };
  data.layers = data.layers || {};
  data.layers[id] = {
    zoomRange: [3, 12],
    overrides: ["zoomRange"],
  };
  localStorage.setItem(key, JSON.stringify({ version: 6, data }));
  return id;
};
