() => {
  const mm = window.__measureManager;
  const key = "foliplus_layer_doc_" + window.map.getContainer().id;
  const raw = localStorage.getItem(key);
  let record = { version: 1 };
  try {
    if (raw) record = JSON.parse(raw) || record;
  } catch {
    // An unreadable record is replaced by a minimal valid one.
  }
  const doc = record.order || { nodes: {} };
  doc.filters = {
    foliplus_measure: {
      measure: {
        touched: true,
        value: { kind: "enum", field: "type", values: ["circle"] },
      },
    },
  };
  record.order = doc;
  localStorage.setItem(key, JSON.stringify(record));
};
