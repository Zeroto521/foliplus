(() => {
  // Resolve the mounted MeasureControl from the captured controls. `mgr` is
  // the lazy manager getter, forced here exactly as the old source splice did.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "MeasureControl",
  );
  if (!ctrl) return;
  window.__measureCtrl = ctrl;
  window.__measureManager = ctrl.mgr;
  window.__map = ctrl._map;
})();
