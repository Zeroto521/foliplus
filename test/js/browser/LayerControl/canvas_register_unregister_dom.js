() => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  if (!api) return null;
  const id = "__test_canvas_reg__";
  const paneName = `foliplus-canvas-${id}`;
  const cvs = api.createCanvas({ id, name: "Canvas Test" });
  cvs.register();

  // Pane model: canvas lives in its own foliplus-layer-pane, registered on the map.
  const pane = window.map.getPane(paneName);
  const inPane = !!pane && pane.classList.contains("foliplus-layer-pane");
  const canvasParent = cvs.element.parentElement === pane;

  // register() only *debounces* the ordering pass, so run it now — the same
  // flush every other pane probe does — and read the z it wrote, so the
  // assertion is not racing the debounce.
  window.__layerCtrl.mgr.enforceOrder();
  const paneZ = pane ? pane.style.zIndex : null;
  // The canvas is a single base-role pane, so its pane z is the ladder's
  // price for its own registry slot. layerList() is the read-only snapshot.
  const idx = layerList().findIndex(l => l.id === id);
  const expectedPaneZ =
    idx >= 0 ? String(window.__layerCtrl.mgr.computeZIndex(idx, "overlay")) : null;

  const item = document.querySelector(`[data-layer-id="${id}"]`);
  const hasItem = !!item;
  // The canvas pane is the export facts' canvasPane; getLayerPanes walks the
  // carrier's panes and a canvas-only layer carries no Leaflet object.
  const registeredPaneName =
    api.getExportFacts(id)?.canvasPane ?? api.getLayerPanes(id)[0] ?? null;

  cvs.unregister();
  const itemAfter = document.querySelector(`[data-layer-id="${id}"]`);
  // unregister keeps the pane for re-register; destroy is what drops it.
  const paneAfterUnregister = !!window.map.getPane(paneName);
  cvs.dispose();
  const paneAfterDestroy = !!window.map.getPane(paneName);

  return {
    hasItem,
    hasItemAfter: !!itemAfter,
    inPane,
    canvasParent,
    paneZ,
    expectedPaneZ,
    registeredPaneName,
    paneAfterUnregister,
    paneAfterDestroy,
  };
};
