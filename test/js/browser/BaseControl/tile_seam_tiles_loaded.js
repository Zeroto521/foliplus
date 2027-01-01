// wait_for_function predicate: at least `min` tile images have finished loading.
min =>
  [...document.querySelectorAll("img.leaflet-tile")].filter(
    t => t.complete && t.naturalWidth > 0,
  ).length >= min;
