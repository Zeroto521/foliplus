() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;

  const fg = L.featureGroup();
  window.__layerCtrl.mgr.registerLayer({
    id: "__keep__",
    name: "Keep Me",
    role: "base",
    layer: fg,
    paneName: "customPane",
    iconSvg: '<svg viewBox="0 0 4 4"><rect width="2" height="2"/></svg>',
  });
  const before = api.getLayer("__keep__");
  const beforeCb = {
    name: before.name,
    role: before.role,
    layerSame: window.__layerCtrl.mgr.findLayer("__keep__") === fg,
    // The registered pane name has no public read: report the content panes.
    paneName: window.__layerCtrl.mgr.layerRegistry.get("__keep__")?.paneName ?? null,
    // iconSvg has no public read (getStyle carries the glyph, not the markup).
    iconSvg: window.__layerCtrl.mgr.layerRegistry.get("__keep__")?.iconSvg ?? null,
  };

  // Re-register with only the id — nothing else should change.
  window.__layerCtrl.mgr.registerLayer({ id: "__keep__" });
  const after = api.getLayer("__keep__");
  const afterCb = {
    name: after.name,
    role: after.role,
    layerSame: window.__layerCtrl.mgr.findLayer("__keep__") === fg,
    paneName: window.__layerCtrl.mgr.layerRegistry.get("__keep__")?.paneName ?? null,
    iconSvg: window.__layerCtrl.mgr.layerRegistry.get("__keep__")?.iconSvg ?? null,
  };

  api.unregisterLayer("__keep__");
  return { before: beforeCb, after: afterCb };
};
