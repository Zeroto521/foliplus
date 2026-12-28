() => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const out = {};
  out.unknownOk = (() => {
    try {
      api.moveLayer("nope", "front");
      return true;
    } catch (e) {
      return false;
    }
  })();
  return out;
};
