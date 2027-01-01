() => {
  // The refused second instance must mount once the first owner released the
  // namespace: a leaked record refcount or a poisoned instance would keep it
  // half-mounted instead.
  const map = window.map;
  const [first, second] = window.__heatmapCtrls;
  const count = () => document.querySelectorAll(".foliplus-heatmap-ctrl").length;
  const before = count();
  map.removeControl(first);
  const afterRemove = count();
  map.addControl(second);
  return {
    before,
    afterRemove,
    afterReadd: count(),
    hasManager: second.managerInstance != null,
    refused: second.isRefused === true,
  };
};
