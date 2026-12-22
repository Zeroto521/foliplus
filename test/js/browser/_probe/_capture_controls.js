(() => {
  // Record every Leaflet control as it mounts. Installed right after Leaflet
  // loads and before the folium controls' IIFEs run, so probes can resolve
  // control objects by CONFIG.name without splicing assignments into the
  // rendered bundles.
  if (window.__allCtrls) return;
  window.__allCtrls = [];
  const addTo = L.Control.prototype.addTo;
  L.Control.prototype.addTo = function (map) {
    const control = addTo.call(this, map);
    window.__allCtrls.push(this);
    return control;
  };
})();
