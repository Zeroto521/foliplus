(() => {
  // Export renderer dependencies the page does not load from its CDN. The
  // scheduler stub is already installed by `_export_stubs` (helper.py splices
  // it before this probe runs); GeoTIFF/pako are only touched by the export
  // functions.
  window.GeoTIFF = { writeArrayBuffer: () => new ArrayBuffer(0) };
  window.pako = { deflate: a => a };

  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "ExportControl",
  );
  if (!ctrl) return;
  window.__exportCtrl = ctrl;
  window.__exportManager = ctrl.mgr;
  // Deliberate probe: expose the mounted control's Leaflet map to the browser
  // test page. L.Control has no public accessor, and the page drives real map
  // actions (pan/zoom) through the live map.
  window.__map = ctrl._map;
})();
