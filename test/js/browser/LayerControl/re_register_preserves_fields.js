() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;
  const snapshotOf = id => (api.exportSnapshot ? api.exportSnapshot(id) : null);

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
    layerSame: snapshotOf("__keep__")?.carrier === fg,
    // The registered pane name has no public read: report the content panes.
    paneName: api.getLayerPanes("__keep__")[0] ?? null,
    // iconSvg has no public read (getStyle carries the glyph, not the markup).
    iconSvg: null,
  };

  // Re-register with only the id — nothing else should change.
  window.__layerCtrl.mgr.registerLayer({ id: "__keep__" });
  const after = api.getLayer("__keep__");
  const afterCb = {
    name: after.name,
    role: after.role,
    layerSame: snapshotOf("__keep__")?.carrier === fg,
    paneName: api.getLayerPanes("__keep__")[0] ?? null,
    iconSvg: null,
  };

  api.unregisterLayer("__keep__");
  return { before: beforeCb, after: afterCb };
};
