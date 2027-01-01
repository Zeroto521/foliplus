// wait_for_function predicate: enough tile images have finished loading.
() =>
  [...document.querySelectorAll("img.leaflet-tile")].filter(
    t => t.complete && t.naturalWidth > 0,
  ).length >= 9;
