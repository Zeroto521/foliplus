// Expand the LayerControl panel once the map's own scripts have run.
// The panel ships collapsed and LayerControl's IIFE runs before
// DOMContentLoaded, so the click has to be scheduled after it. Needed for
// reload tests: after a reload there is no interaction left in the test to
// expand it, and the rows are not rendered until the panel opens.
document.addEventListener("DOMContentLoaded", function () {
  var c = document.querySelector(".foliplus-layer-ctrl");
  if (c) c.querySelector(".foliplus-toggle-btn").click();
});
