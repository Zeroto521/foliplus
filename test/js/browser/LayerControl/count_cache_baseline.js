// Count-cache baseline: warm (cache hit) vs cold (forced invalidation) reads.
//
// The row count is a geometric derivation. It is read on the commit/repaint
// path (repaintRowContent / writeRoleCount), so the cache keys the read by
// (layerId, content version). This probe builds 20 layers of 1000 polygon
// leaves (20k leaves total), then times a full count read of all layers in
// two states in a real browser:
//   warm — every count already cached, so reads are O(1) map lookups;
//   cold — each layer's content version was bumped through the canonical
//          invalidateType path, so each read re-walks its 1000 leaves.
// The ratio locks in the cost the cache removes. No absolute threshold is
// asserted: CI machine speed must not decide correctness.
() => {
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  const ctrl = window.__layerCtrl;
  const m = ctrl && ctrl.mgr;
  const ui = m && m.ui;
  if (!api || !ui || !ui.uiContainer) return null;
  const N_LAYERS = 20;
  const N_LEAVES = 1000;
  const ids = [];
  const mkGroup = () => {
    const g = L.layerGroup();
    const poly = () =>
      L.polygon([
        [0, 0],
        [0, 0.001],
        [0.001, 0],
      ]);
    for (let i = 0; i < N_LEAVES; i++) g.addLayer(poly());
    return g;
  };
  for (let i = 0; i < N_LAYERS; i++) {
    const id = "bench_" + i;
    const g = mkGroup();
    window[id] = g; // findLayer resolves registered layers through window globals
    window.__layerCtrl.mgr.registerLayer({
      id,
      name: "Bench " + i,
      layer: g,
      folder: "Bench",
    });
    ids.push(id);
  }
  const time = fn => {
    const t0 = performance.now();
    const out = fn();
    return +(performance.now() - t0).toFixed(3);
  };
  // One full read of every layer's count.
  const readAll = () => {
    let total = 0;
    for (const id of ids) total += api.getFeatureCount(id) || 0;
    return total;
  };

  // Warm: many hits over the same 20k leaves, timed as a batch so a sub-ms
  // per-read cost is still measurable. One read fills the cache first.
  const warmTotal = readAll();
  const WARM_READS = 30;
  const warmBatchMs = time(() => {
    for (let i = 0; i < WARM_READS; i++) readAll();
  });

  // Cold: bump every content version through the canonical content-change
  // path before each read, so each one re-walks all 20k leaves. Three
  // repetitions; the batch is the sum of the re-walks.
  const bumpAll = () => {
    for (const id of ids) m.invalidateType(id);
  };
  // The bump is deliberately OUTSIDE the measured call: only readAll is timed
  // in both states. Timing bumpAll too would add 20 invalidateType calls to the
  // cold number, and the warm < cold assertion could then pass with the cache
  // disabled (warm re-walks 20k leaves; cold re-walks 20k leaves PLUS the
  // bumps). Both groups must pay the same price except for the cache hit.
  const COLD_READS = 3;
  let coldBatchMs = 0;
  for (let i = 0; i < COLD_READS; i++) {
    bumpAll(); // each read must re-walk: invalidate BEFORE the timed call
    coldBatchMs += time(readAll); // only the read is timed, never the bump
  }
  const coldTotal = readAll(); // cached again after the last cold read

  // Per full-panel-read averages, comparable between the two states.
  const warmMs = +(warmBatchMs / WARM_READS).toFixed(4);
  const coldMs = +(coldBatchMs / COLD_READS).toFixed(3);
  return {
    layers: N_LAYERS,
    leavesPerLayer: N_LEAVES,
    totalLeaves: N_LAYERS * N_LEAVES,
    warmReads: WARM_READS,
    coldReads: COLD_READS,
    warmTotal,
    coldTotal,
    warmBatchMs,
    coldBatchMs,
    warmMs,
    coldMs,
    ratio: +(coldMs / (warmMs || 0.0001)).toFixed(1),
  };
};
