// Real reload panel-open e2e: read the layer_doc `ui` domain.
// Flushes the debounce first so the latest transition is on disk, then finds
// the record by this map's scoped key. The key's suffix is the map container's
// id (scopedStorageKey -> `foliplus_layer_doc_<containerId>`), read off the panel
// that lives in this map: a page with several maps would otherwise let a prefix
// match win and read another map's record. A map with no container id has no
// single scoped key, so fail loudly instead of guessing a full-prefix match.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl || !ctrl.mgr || !ctrl.mgr.controlState) return null;
  const coreLayer =
    window.foliplus && window.foliplus.core && window.foliplus.core.layer;
  if (coreLayer && coreLayer.flushLayerDoc) coreLayer.flushLayerDoc(ctrl.mgr.map);
  const containerId =
    document.querySelector(".foliplus-layer-ctrl")?.closest(".leaflet-container")?.id ??
    "";
  if (!containerId) return { error: "no-map-container-id" };
  const scoped = `foliplus_layer_doc_${containerId}`;
  const keys = Object.keys(localStorage).filter(k => k === scoped);
  if (keys.length === 0) return { error: "no-layer-doc-record" };
  const parsed = JSON.parse(localStorage.getItem(keys[0]));
  return {
    keys,
    key: keys[0],
    version: parsed.version,
    isPanelOpen:
      parsed.ui && "isPanelOpen" in parsed.ui ? parsed.ui.isPanelOpen : undefined,
  };
};
