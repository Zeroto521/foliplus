// Real reload panel-open e2e: read the map-scoped control_state record.
// Flushes the debounce first so the latest transition is on disk, then finds
// the record by its scoped-key prefix (never hardcode the map container id).
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl || !ctrl.mgr || !ctrl.mgr.controlState) return null;
  ctrl.mgr.controlState.flushAll();
  const keys = Object.keys(localStorage).filter(k =>
    k.startsWith("foliplus_control_state_"),
  );
  if (keys.length === 0) return { error: "no-control-state-record" };
  const parsed = JSON.parse(localStorage.getItem(keys[0]));
  return {
    keys,
    key: keys[0],
    version: parsed.version,
    name: parsed.name,
    panelOpen:
      parsed.data && "panelOpen" in parsed.data ? parsed.data.panelOpen : undefined,
  };
};
