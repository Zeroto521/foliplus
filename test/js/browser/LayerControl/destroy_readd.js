// removeControl → addControl must tear down the full LayerAPI (back to the
// lightweight stub) and then upgrade it again (fresh LayerController), with the
// panel re-attached. The bringToFront patch is a second lifetime: it stays
// installed while the control is mounted and is restored on remove.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl) throw new Error("__layerCtrl not exposed");
  window.map.removeControl(ctrl);
  // With the control gone the guard must have restored Leaflet's original.
  const originalBringToFront = L.Path.prototype.bringToFront;
  const isStub = () => {
    const api = window.map.foliplus.LayerAPI;
    const probe =
      Object.getOwnPropertyDescriptor(api, "layerIds") ??
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(api), "layerIds");
    return !probe?.get;
  };
  const afterRemoveStub = isStub();
  window.map.addControl(ctrl);
  const afterAddFull = !isStub();
  const patchAliveWhileMounted = L.Path.prototype.bringToFront !== originalBringToFront;
  window.map.removeControl(ctrl);
  const patchRestoredOnRemove = L.Path.prototype.bringToFront === originalBringToFront;
  window.map.addControl(ctrl); // leave the page as the scenario found it
  return {
    afterRemoveStub,
    afterAddFull,
    panelAttached: !!document.querySelector(".foliplus-panel-content"),
    patchAliveWhileMounted,
    patchRestoredOnRemove,
  };
};
