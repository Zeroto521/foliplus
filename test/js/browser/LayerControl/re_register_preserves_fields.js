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
  const before = api.layers.find(l => l.id === "__keep__");
  const beforeCb = {
    name: before.name,
    role: before.role,
    layerSame: before.layer === fg,
    paneName: before.paneName,
    iconSvg: before.iconSvg,
  };

  // Re-register with only the id — nothing else should change.
  window.__layerCtrl.mgr.registerLayer({ id: "__keep__" });
  const after = api.layers.find(l => l.id === "__keep__");
  const afterCb = {
    name: after.name,
    role: after.role,
    layerSame: after.layer === fg,
    paneName: after.paneName,
    iconSvg: after.iconSvg,
  };

  api.unregisterLayer("__keep__");
  return { before: beforeCb, after: afterCb };
};
