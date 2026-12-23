name => {
  // Wait until the LayerAPI view includes the named layer.
  const c = window.__layerCtrl;
  if (!c) return false;
  const api = window.map && window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return false;
  return api.view().rows.some(r => r.name === name);
};
