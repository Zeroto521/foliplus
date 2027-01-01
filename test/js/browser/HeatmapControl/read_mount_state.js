() =>
  (window.__heatmapCtrls || []).map(c => ({
    // The backing field only: `c.manager` is a lazy getter that would
    // construct a manager and turn "was one built?" into always-true.
    hasManager: c.managerInstance != null,
    refused: c.isRefused === true,
    hidden: !!(c._container && c._container.hidden),
    childCount: c._container ? c._container.children.length : -1,
    // Leaflet's `_container` is the outer control bar; the component root
    // (`.foliplus-heatmap-ctrl`) is the panel it contains. The refused mount
    // returns an inert hidden div, so it has no such descendant.
    mountedClass: !!(
      c._container && c._container.querySelector(".foliplus-heatmap-ctrl")
    ),
  }));
