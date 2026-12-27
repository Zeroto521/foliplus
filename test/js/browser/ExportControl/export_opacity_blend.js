() => {
  // Create a marker layer with an explicit pane and set its opacity to 0.4.
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  const TILE = window.foliplus?.core?.layer?.LAYER_KIND?.TILE ?? "tile";
  if (!api) return null;

  // Simulate user hiding tile layers so the export canvas has only the
  // marker — without this the opaque tile pixels would mask the marker's
  // alpha in the final image. `dispatch` records the intent and drives
  // the map; directly writing `layer.visible` would no longer reach the
  // executor after #498 collapsed that mirror.
  for (const li of [...layerList()]) {
    if (li.carrierKind === TILE)
      api.dispatch({ kind: "visibility", id: li.id, visible: false });
  }

  const id = "__export_opacity_marker__";
  const paneName = "__export_opacity_pane__";
  const g = api.createLayers({
    id,
    name: "Opacity Marker",
    panes: [{ name: paneName }],
  });
  // Two reasons for a data-URI icon instead of the Leaflet default:
  // (1) Determinism: the default marker-icon.png is NOT in the offline CDN
  //     cache (test/python/cdn.json has no marker-icon entry), so a bare
  //     L.marker loads its icon over the network -- which the test route
  //     blocks -- and the icon load fails silently. Whether the marker
  //     paints at all becomes an icon-loading race, not a property of the
  //     code under test.
  // (2) Known color: the default icon is a blue pin (approx 46,133,203),
  //     not "red" as the old docstring claimed. A solid red 230,30,30 icon
  //     pins the blended color so the pixel assertion below is not coupled
  //     to Leaflet's exact default pin artwork or version drift.
  const icon = L.icon({
    iconUrl: `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGN8Jif3nwEPYMInOXwUAAA19gIxetnLYAAAAABJRU5ErkJggg==`,
    iconSize: [8, 8],
    iconAnchor: [4, 4],
  });
  const marker = L.marker([26.08, 119.3], { icon });
  g.mainLayer.addLayer(marker);
  g.register();

  // Read the content panes from the public read: the panes the layer actually
  // paints into, not the registered primary pane name.
  const info = layerList().find(l => l.id === id);
  const panes = info ? api.getLayerPanes(info.id) : [];
  if (!panes.length) throw new Error("Layer not registered");
  const pane = window.map.getPane(panes[0]);
  if (!pane) throw new Error(`Pane not found: ${panes[0]}`);
  pane.style.opacity = "0.4";

  return { marker: true, paneName: panes[0], panes, paneOpacity: "0.4" };
};
