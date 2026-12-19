values => {
  const m = window.__measureManager;
  const filter = v => ({ kind: "enum", field: "type", values: [v] });
  m.queueFilter(filter("marker"));
  m.queueFilter(filter("polygon"));
  const before = m.layerApi.getFilterValue(m.layerId, "measure");
  return { before: before || null, pending: m.filterFrame.pending() };
};
