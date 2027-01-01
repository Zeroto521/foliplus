values => {
  // Two capability writes in one frame, then a read BEFORE the frame fires.
  // The queued write must not be visible yet: the public setter stays sync.
  const m = window.__heatmapCtrl.manager;
  const source = m.selectedLayerId;
  const setter = m.queueFilter.bind(m);
  const atom = v => ({
    kind: "atom",
    field: "val",
    op: "between",
    range: [v, v + 0.001],
  });
  setter(atom(26.07));
  setter(atom(26.08));
  const before = m.layerApi.getFilterValue(m.layerId, source);
  const pending = m.filterFrame.pending();
  return { before: before || null, pending };
};
