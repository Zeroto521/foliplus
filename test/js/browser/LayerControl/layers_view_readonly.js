() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;
  const out = {};

  const rows = api.view().rows;
  const ids = api.exportLayerIds ? api.exportLayerIds() : [];

  // Read operations still work
  out.length = ids.length;
  out.firstId = ids[0] ?? null;
  out.mapped = ids.map(id => id).length;

  const threw = fn => {
    try {
      fn();
      return false;
    } catch (e) {
      return true;
    }
  };

  // Direct mutations must throw: both public read arrays are frozen.
  out.pushThrew = threw(() => rows.push({}));
  out.spliceThrew = threw(() => rows.splice(0, 1));
  out.assignThrew = threw(() => {
    rows[0] = {};
  });
  out.shiftThrew = threw(() => rows.shift());
  out.idsPushThrew = threw(() => ids.push("nope"));

  return out;
};
