() => {
  const m = window.__heatmapCtrl.manager;
  const other = m.pointLayers.find(p => p.name === "Points 2");
  const key = `foliplus_heatmap_${m.map.getContainer().id}`;
  // Let the manager write the current versioned envelope, then swap in the
  // persisted selection — the reader applies only the current shape.
  m.saveConfig();
  const record = JSON.parse(localStorage.getItem(key));
  record.data.layerId = other.id;
  record.data.field = "val";
  localStorage.setItem(key, JSON.stringify(record));
  return { id: other.id, key };
};
