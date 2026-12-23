(() => {
  // Export renderer dependencies the page does not load from its CDN. The
  // manager is created by the `mgr` read below, so the scheduler stub must be
  // installed first; GeoTIFF/pako are only touched by the export functions.
  window.GeoTIFF = { writeArrayBuffer: () => new ArrayBuffer(0) };
  window.pako = { deflate: a => a };
  window.__foliplusExportScheduler = () => 0;

  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "ExportControl",
  );
  if (!ctrl) return;
  window.__exportCtrl = ctrl;
  window.__exportManager = ctrl.mgr;
  window.__map = ctrl._map;
})();
