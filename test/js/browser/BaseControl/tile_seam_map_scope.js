// Per-map snap marker and computed tile blend modes.
() =>
  [...document.querySelectorAll(".leaflet-container")].map(container => ({
    snapped: container.classList.contains("foliplus-tile-snap"),
    modes: [...container.querySelectorAll("img.leaflet-tile")].map(
      tile => getComputedStyle(tile).mixBlendMode,
    ),
  }));
