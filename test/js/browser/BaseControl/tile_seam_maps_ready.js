// wait_for_function predicate: every map container has loaded, opaque tiles.
() =>
  [...document.querySelectorAll(".leaflet-container")].every(container =>
    [...container.querySelectorAll("img.leaflet-tile")].some(
      t => t.complete && t.naturalWidth > 0 && getComputedStyle(t).opacity === "1",
    ),
  );
