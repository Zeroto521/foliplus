// Real reload panel-open e2e: read the layer_doc `ui` domain.
// Flushes the debounce first so the latest transition is on disk, then finds
// the record by this map's scoped key. The key's suffix is the map container's
// id (scopedStorageKey -> `foliplus_layer_doc_<containerId>`), read off the panel
// that lives in this map: a page with several maps would otherwise let the first
// prefix match win (the old `keys[0]`), which read another map's record.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl || !ctrl.mgr || !ctrl.mgr.controlState) return null;
  ctrl.mgr.controlState.flushAll();
  const containerId =
    document.querySelector(".foliplus-layer-ctrl")?.closest(".leaflet-container")?.id ??
    "";
  const keys = Object.keys(localStorage).filter(
    k =>
      k.startsWith("foliplus_layer_doc_") &&
      (containerId ? k === `foliplus_layer_doc_${containerId}` : true),
  );
  if (keys.length === 0) return { error: "no-layer-doc-record" };
  const parsed = JSON.parse(localStorage.getItem(keys[0]));
  return {
    keys,
    key: keys[0],
    version: parsed.version,
    panelOpen: parsed.ui && "panelOpen" in parsed.ui ? parsed.ui.panelOpen : undefined,
  };
};
