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
  return { dpr, tiles };
};
