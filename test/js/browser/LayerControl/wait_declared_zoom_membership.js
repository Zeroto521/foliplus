// Waits for the declared-zoom membership rule to hold: a layer named
// "Declared" is on the map exactly when the current zoom is inside the
// declared [8, 12] range. This is the observable the probe asserts; polling
// (rather than sleeping) is what makes the test deterministic. Passed to
// page.wait_for_function.
() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  const li = api ? layerList().find(l => l.name === "Declared") : null;
  const carrier = li && api.exportSnapshot ? api.exportSnapshot(li.id)?.carrier ?? null : null;
  if (!carrier) return false;
  const z = window.map.getZoom();
  const inRange = z >= 8 && z <= 12;
  return window.map.hasLayer(carrier) === inRange;
};
