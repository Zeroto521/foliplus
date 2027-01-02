() => {
  // A DivIcon whose inline <svg> takes its paint from presentation attributes
  // only: fill="none" stroke="#ff0000". The export clones the <svg> and
  // serialises it as a standalone image; the clone must keep fill="none" so
  // the shape's interior stays the export background while only the stroke
  // paints. jsdom cannot cascade presentation attributes into computed style,
  // so this real-browser case is the attribute-form proof (#2587 residual).
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  const TILE = window.foliplus?.core?.layer?.LAYER_KIND?.TILE ?? "tile";
  if (!api) return { error: "no LayerApi" };
  for (const li of [...layerList()]) {
    if (li.kind === TILE)
      api.dispatch({ kind: "visibility", id: li.id, visible: false });
  }

  const id = "__export_divicon_attr_svg_none__";
  const paneName = "__export_divicon_attr_svg_none_pane__";
  const g = api.createLayers({
    id,
    name: "DivIcon Attribute SVG",
    panes: [{ name: paneName }],
  });
  const icon = L.divIcon({
    className: "",
    html:
      '<svg width="64" height="64">' +
      '<path d="M6 6 H58 V58 H6 Z" fill="none" stroke="#ff0000" stroke-width="4"></path>' +
      "</svg>",
    iconSize: [64, 64],
    iconAnchor: [32, 32],
  });
  const marker = L.marker([26.08, 119.3], { icon });
  g.mainLayer.addLayer(marker);
  g.register();

  const svg = marker.getElement() && marker.getElement().querySelector("svg");
  const path = svg ? svg.querySelector("path") : null;
  const cs = path ? getComputedStyle(path) : null;
  return {
    marker: true,
    paneName,
    pathFill: cs ? cs.fill : null,
    pathStroke: cs ? cs.stroke : null,
    mapBg: getComputedStyle(window.map.getContainer()).backgroundColor,
    // Marker is centered at CSS (640,360) -> export canvas (640,360); a 64x64
    // icon anchored [32,32] spans canvas (576..704, 296..424). The stroke
    // sits on the path edge (canvas ~584..592 left band); the interior window
    // is well inside the shape.
    windows: {
      interior: { x: 610, y: 330, w: 60, h: 60 },
      border: { x: 578, y: 320, w: 16, h: 80 },
    },
  };
};
