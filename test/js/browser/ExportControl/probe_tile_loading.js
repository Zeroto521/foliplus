() => {
  // Diagnostic for the two-basemap composite test. Reports each LayerControl
  // entry's panes / kind / opacity so a failure tells you which basemap
  // was missing from the export.
  const api = window.map && window.map.foliplus && window.map.foliplus.LayerAPI;
  const ids = api && api.exportLayerIds ? api.exportLayerIds() : [];
  const layers = ids.map(id => {
    const li = api.getLayer(id);
    const style = api.getStyle(id);
    return {
      id,
      name: li ? li.name : null,
      role: li ? li.role : null,
      visible: api.intentVisible ? api.intentVisible(id) : null,
      paneName: api.getLayerPanes(id)[0] ?? null,
      layerType: li ? li.kind : null,
      opacity: style && style.opacity !== undefined ? style.opacity : null,
    };
  });
  const tileImgs = document.querySelectorAll("img.tile");
  const panes = Array.from(
    document.querySelectorAll(
      '[id^="foliplus-pane-"], [id^="foliplus-canvas-"], [id^="foliplus-color-"]',
    ),
  ).map(p => p.id);
  return {
    ok: true,
    layers,
    panes,
    tileImgCount: tileImgs.length,
    firstTileSrc: tileImgs[0] ? tileImgs[0].src.slice(0, 60) : null,
  };
};
