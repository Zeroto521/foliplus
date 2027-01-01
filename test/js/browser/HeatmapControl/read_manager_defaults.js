() => {
  // Read the heatmap manager's initialized default values.
  const m = window.__heatmapCtrl.manager;
  return {
    numClasses: m.numClasses,
    borderWeight: m.borderWeight,
    borderColor: m.borderColor,
    isLabelShown: m.isLabelShown,
    method: m.method,
    scheme: m.scheme,
    agg: m.agg,
  };
};
