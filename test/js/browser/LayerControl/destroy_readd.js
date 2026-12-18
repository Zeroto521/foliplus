// removeControl → addControl must tear down the full LayerAPI (back to the
// lightweight stub) and then upgrade it again (fresh LayerController), with the
// panel re-attached.
() => {
  const ctrl = window.__layerCtrl;
  if (!ctrl) throw new Error("__layerCtrl not exposed");
  window.map.removeControl(ctrl);
  const isStub = () => {
    const api = window.map.foliplus.LayerAPI;
    const probe =
      Object.getOwnPropertyDescriptor(api, "layerIds") ??
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(api), "layerIds");
    return !probe?.get;
  };
  const afterRemoveStub = isStub();
  window.map.addControl(ctrl);
  return {
    afterRemoveStub,
    afterAddFull: !isStub(),
    panelAttached: !!document.querySelector(".foliplus-panel-content"),
  };
};
