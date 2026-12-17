async () => {
  // Gate 1: the zoomend sweep path. A folium show=False layer has no
  // hiddenLayerIds entry and (before the fix) the sweep's applyLayerState
  // would unconditionally addLayer on every zoomend — putting the layer
  // on the map while the checkbox stayed unchecked. This test verifies
  // that a zoomend sweep does not resurrect a layer the author left
  // off the map.
  const probe = window.__probe || {};
  const id = probe.id;
  if (!id) return { error: "window.__probe.id not set by Python test" };

  // The per-map global is named after the container's id, not window.map.
  const el = document.querySelector(".leaflet-container");
  const map = (el && window[el.id]) || window.map;
  if (!map) return { error: "map not found" };
  const api = map.foliplus && map.foliplus.LayerAPI;
  const layerList = () => (api.exportLayerIds ? api.exportLayerIds() : []).map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return { error: "LayerAPI not found" };

  const mgr = window.__layerCtrl && window.__layerCtrl.mgr;
  // Debug: inspect what's available.
  const debug = {
    hasFindLayer: mgr ? typeof mgr.findLayer : undefined,
    layersCount: layerList().length,
    layersIds: layerList().map(l => l.id),
    mapLayers: map._layers ? Object.keys(map._layers) : null,
  };

  // layerList() reads only the public LayerAPI; findLayer is controller-internal
  // test support reached through window.__layerCtrl, never the public LayerAPI.
  let layer = null;
  if (mgr) {
    layer = mgr.findLayer(id);
  }
  if (!layer) {
    return {
      error: `layer ${id} not found via __layerCtrl.mgr.findLayer`,
      debug,
    };
  }

  const beforeOnMap = map.hasLayer(layer);
  const row = document.querySelector(`[data-layer-id="${id}"]`);
  const cb = row?.querySelector('input[type="checkbox"]');
  const beforeRowChecked = cb?.checked ?? null;

  // Trigger a zoomend sweep.
  const before = map.getZoom();
  map.setZoom(Math.max(1, before - 1));
  await new Promise(resolve => map.once("zoomend", resolve));
  map.setZoom(before);
  await new Promise(resolve => map.once("zoomend", resolve));

  const afterOnMap = map.hasLayer(layer);
  const afterRowChecked = cb?.checked ?? null;

  // The test verifies that the zoom sweep doesn't ADD a layer that was off
  // the map. On folium 0.14, show=False doesn't prevent add_to from placing
  // the layer, so beforeOnMap may be true — in that case the sweep is not
  // "adding" anything, and the relevant check is that the layer doesn't change.
  const wasOffMap = beforeOnMap === false;
  return {
    beforeOnMap,
    afterOnMap,
    // If the layer was off the map, the sweep must not add it.
    stayedOff: wasOffMap ? afterOnMap === false : true,
    // The layer must not change state during the sweep (whether it starts on
    // or off the map — folium versions differ on the initial placement).
    stateUnchanged: beforeOnMap === afterOnMap,
    beforeRowChecked,
    afterRowChecked,
    rowConsistent: beforeRowChecked === afterRowChecked,
  };
};
