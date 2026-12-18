() => {
  "use strict";
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return null;
  const out = {};
  const rows = api.view().rows;
  const ids = api.layerIds;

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

  // Direct mutations must throw on both public read arrays. Strict mode makes
  // an index assignment throw too (a frozen array in sloppy mode swallows it).
  out.pushThrew = threw(() => rows.push({}));
  out.spliceThrew = threw(() => rows.splice(0, 1));
  out.assignThrew = threw(() => {
    rows[0] = {};
  });
  out.shiftThrew = threw(() => rows.shift());
  out.idsPushThrew = threw(() => ids.push("nope"));
  out.idsSpliceThrew = threw(() => ids.splice(0, 1));
  out.idsAssignThrew = threw(() => {
    ids[0] = "nope";
  });
  out.idsShiftThrew = threw(() => ids.shift());

  return out;
};
