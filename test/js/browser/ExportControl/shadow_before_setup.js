() => {
  // Build the shadow-equivalence baseline scenario, before any v6 facts slot:
  // two registered marker layers with their own shadow panes, then one shadow
  // moved into a shared pane, an unregistered marker sharing that pane, and a
  // suppressed shadow. Only real Leaflet DOM is used.
  const api = window.map.foliplus && window.map.foliplus.LayerAPI;
  if (!api) return { error: "no LayerAPI" };
  const px =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGN8Jif3nwEPYMInOXwUAAA19gIxetnLYAAAAABJRU5ErkJggg==";
  const icon = L.icon({
    iconUrl: px,
    iconSize: [8, 8],
    iconAnchor: [4, 4],
    shadowUrl: px,
    shadowSize: [8, 8],
    shadowAnchor: [4, 4],
  });
  const make = id => {
    const g = api.createLayers({
      id,
      name: id,
      panes: [{ name: `probe_pane_${id}` }],
    });
    const marker = L.marker([26.08, 119.3], { icon }).addTo(g.mainLayer);
    g.register();
    return marker;
  };
  const a = make("shadow_a");
  const b = make("shadow_b");
  const c = make("shadow_c");
  // Not registered with LayerControl: a shadow in the shared pane that the
  // per-leaf walk cannot attribute to any exported layer.
  const outsider = L.marker([26.08, 119.3], { icon }).addTo(window.map);
  const shadows = {
    a: a._shadow,
    b: b._shadow,
    c: c._shadow,
    outsider: outsider._shadow,
  };
  const missing = Object.entries(shadows)
    .filter(([, el]) => !el)
    .map(([k]) => k);
  if (missing.length) return { error: `no shadow for ${missing.join(",")}` };
  // Shared pane: a foreign shadow in a's pane. b's own shadow is re-pinned to
  // b's pane by the layer machinery, so only an unmanaged element can share.
  const shared = shadows.a.parentElement;
  shared.appendChild(shadows.outsider);
  // Suppressed: the admission filter drops a display:none root.
  shadows.c.style.display = "none";
  window.__shadowProbe = shadows;
  return {
    ok: true,
    sharedPane: shared.className,
    panes: Object.fromEntries(
      Object.entries(shadows).map(([k, el]) => [k, el.parentElement.className]),
    ),
  };
};
