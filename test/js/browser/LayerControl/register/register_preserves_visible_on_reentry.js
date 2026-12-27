() => {
  // Register, hide the layer through the public intent API, unregister,
  // re-register. The stored intent must survive the re-entry — that is what
  // `applyIntentState` replays on first registration. `getVisibilityVerdict` reports
  // the user's own choice (persisted), so `true` here means the intent
  // default stood through the re-registration; `false` means the hide
  // recorded by `dispatch` still stands.
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;
  const fg = L.featureGroup();
  window.__layerCtrl.mgr.registerLayer({ id: "__test_vis__", layer: fg });
  const defaultVisible =
    api.getVisibilityVerdict("__test_vis__")?.intentVisible ?? null;
  api.dispatch({ kind: "visibility", id: "__test_vis__", visible: false });
  api.unregisterLayer("__test_vis__");
  window.__layerCtrl.mgr.registerLayer({ id: "__test_vis__", layer: L.featureGroup() });
  const newVisible = api.getVisibilityVerdict("__test_vis__")?.intentVisible ?? null;
  // Cleanup
  api.unregisterLayer("__test_vis__");
  return { defaultVisible, newVisible };
};
