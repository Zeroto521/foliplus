(() => {
  // Folium names the map variable `map_<hash>`; the Python renderer passes the
  // name as data instead of building a script string, and this script resolves
  // it on the window where the top-level `var` already lives.
  const holder = document.querySelector("[data-foliplus-map-var]");
  if (holder) window.map = window[holder.dataset.foliplusMapVar];
})();
