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
  window.__map = ctrl.getMap();
})();
