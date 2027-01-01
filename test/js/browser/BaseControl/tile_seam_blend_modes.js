// Computed mix-blend-mode of every tile image.
() =>
  [...document.querySelectorAll("img.leaflet-tile")].map(
    t => getComputedStyle(t).mixBlendMode,
  );
