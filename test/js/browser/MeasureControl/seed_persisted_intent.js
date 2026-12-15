() => {
  const mm = window.__measureManager;
  const key = "foliplus_layer_doc_" + window.map.getContainer().id;
  const raw = localStorage.getItem(key);
  let record = { version: 2 };
  try {
    if (raw) record = JSON.parse(raw) || record;
  } catch {
    // An unreadable record is replaced by a minimal valid one.
  }
  const intent = record.intent || { renamedNames: {}, layers: {} };
  const layerId = mm.layerId;
  const layers = intent.layers || {};
  const filter = (layers[layerId] && layers[layerId].filter) || {};
  filter.measure = {
    value: { kind: "enum", field: "type", values: ["circle"] },
    owned: true,
  };
  intent.layers = {
    ...layers,
    [layerId]: { ...(layers[layerId] || { overrides: [] }), filter },
  };
  record.intent = intent;
  localStorage.setItem(key, JSON.stringify(record));
};
