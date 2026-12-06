// Tile device-pixel geometry, for the device-grid snap guard.
// options: { clear?: boolean }
options => {
  if (options.clear) {
    // RED control: drop the snap's inline adjustment.
    for (const tile of document.querySelectorAll("img.leaflet-tile")) {
      tile.style.marginLeft = "";
      tile.style.marginTop = "";
      tile.style.width = "";
      tile.style.height = "";
    }
  }
  const dpr = window.devicePixelRatio;
  const tiles = [...document.querySelectorAll("img.leaflet-tile")].map(tile => {
    const rect = tile.getBoundingClientRect();
    return {
      left: rect.left * dpr,
      top: rect.top * dpr,
      right: rect.right * dpr,
      bottom: rect.bottom * dpr,
      marginLeft: tile.style.marginLeft,
      width: tile.style.width,
    };
  });
  // Gaps between neighbours, in device pixels: positive means uncovered
  // surface between two tiles, negative means overlap. Pairs are matched by
  // near-alignment, not exact adjacency, because a snapped pair overlaps.
  const gaps = [];
  for (const a of tiles) {
    for (const b of tiles) {
      if (a === b) continue;
      if (Math.abs(a.top - b.top) < 1 && Math.abs(b.left - a.right) < 2) {
        gaps.push(b.left - a.right);
      }
      if (Math.abs(a.left - b.left) < 1 && Math.abs(b.top - a.bottom) < 2) {
        gaps.push(b.top - a.bottom);
      }
    }
  }
  return { dpr, tiles, gaps };
};
