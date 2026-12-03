() => {
  const mm = window.__measureManager;
  const key = "foliplus_layer_order_" + window.map.getContainer().id;
  const raw = localStorage.getItem(key);
  let doc = { nodes: {} };
  try {
    if (raw) doc = JSON.parse(raw) || doc;
  } catch {
    // An unreadable record is replaced by a minimal valid one.
  }
  doc.filters = {
    foliplus_measure: {
      measure: {
        touched: true,
        value: { kind: "enum", field: "type", values: ["circle"] },
      },
    },
  };
  localStorage.setItem(key, JSON.stringify(doc));
};
