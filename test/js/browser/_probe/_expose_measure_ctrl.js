(() => {
  // Resolve the mounted MeasureControl from the captured controls. `mgr` is
  // the lazy manager getter, forced here exactly as the old source splice did.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "MeasureControl",
  );
  if (!ctrl) return;
  window.__measureCtrl = ctrl;
  window.__measureManager = ctrl.mgr;
  // Deliberate probe: expose the mounted control's Leaflet map to the browser
  // test page. L.Control has no public accessor; the page drives map actions
  // and derives the scoped-storage key from the live map below.
  window.__map = ctrl._map;
  // The record key is `foliplus_<stem>_<map container id>`: the stem is the
  // owner namespace's last segment (componentIdentity derives both from one
  // stem), and scopedStorageKey is the published platform helper. Deriving the
  // two live values avoids copying the key literal out of the bundle.
  const stem = String(ctrl.constructor.ownerNamespace || "")
    .split(".")
    .pop();
  if (stem) {
    window.__measureStorageKey = window.foliplus.platform.storage.scopedStorageKey(
      ctrl._map,
      stem,
    );
  }
})();
