() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;
  const fg = L.featureGroup();
  // feature must be set directly on the layer instance,
  // not as an option — forEachFeature checks l.feature
  const m1 = L.marker([26.08, 119.3]);
  m1.feature = { type: "Feature" };
  const m2 = L.circleMarker([26.09, 119.31]);
  m2.feature = { type: "Feature" };
  fg.addLayer(m1);
  fg.addLayer(m2);
  window.__layerCtrl.mgr.registerLayer({ id: "__test_extract__", layer: fg });
  const pts = [];
  const shapes = [];
  api.forEachFeature("__test_extract__", feature => {
    // The walk hands out plain data: no Leaflet handle, one point geometry and
    // a numeric properties record (empty here: the markers carry no fields).
    shapes.push({
      keys: Object.keys(feature).sort(),
      geometryType: feature.geometry.type,
      latType: typeof feature.geometry.lat,
      lngType: typeof feature.geometry.lng,
      hasMarker: "marker" in feature,
      propertiesType: typeof feature.properties,
    });
    pts.push(feature.geometry);
  });
  api.unregisterLayer("__test_extract__");
  return {
    count: pts.length,
    lat0: pts[0]?.lat,
    lng0: pts[0]?.lng,
    lat1: pts[1]?.lat,
    lng1: pts[1]?.lng,
    shapes,
  };
};
