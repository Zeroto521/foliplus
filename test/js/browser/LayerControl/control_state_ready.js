() => {
  // The panel's control state exists once the manager mounted.
  const c = window.__layerCtrl;
  return !!c && !!c.mgr && !!c.mgr.controlState;
};
