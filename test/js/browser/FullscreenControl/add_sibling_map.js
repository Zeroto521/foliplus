// Adds a non-fullscreen sibling map container for the scoped-surface test.
// The real map keeps the pseudo class; the sibling must not borrow its surface.
() => {
  const map = document.querySelector(".leaflet-container.leaflet-pseudo-fullscreen");
  if (!map) return false;
  map.id = "map-a";
  const sibling = document.createElement("div");
  sibling.className = "leaflet-container";
  sibling.id = "map-b";
  document.body.appendChild(sibling);
  return true;
};
