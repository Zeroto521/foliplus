() => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const layers = api.createLayers({
    id: "__test__",
    name: "Test",
    panes: [{ name: "__test_graph__" }, { name: "__test_label__" }],
  });
  return {
    hasClearLayers: typeof layers.clearLayers === "function",
    hasRegister: typeof layers.register === "function",
    hasUnregister: typeof layers.unregister === "function",
    hasIsRegistered: typeof layers.isRegistered === "boolean",
    hasMainLayer: !!layers.mainLayer,
    hasBringToFront: typeof layers.bringToFront === "function",
  };
};
