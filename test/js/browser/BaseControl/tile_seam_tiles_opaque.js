// wait_for_function predicate: every tile image is complete and fully opaque.
() =>
  [...document.querySelectorAll("img.leaflet-tile")].every(
    t => t.complete && getComputedStyle(t).opacity === "1",
  );
