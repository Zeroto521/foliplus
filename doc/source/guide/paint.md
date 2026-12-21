# Layer style read

`LayerAPI.getStyle(id)` answers one question for a host page: _what style is
this layer using, and where did each value come from?_ It returns plain,
recursively pure `LayerStyleSnapshot` data for a registered id (and `null` for
an unknown one):

```js
map.foliplus.LayerAPI.getStyle(id);
// {
//   id: "districts-1",
//   opacity: 0.8,                       // whole-layer opacity, 0..1
//   zoomRange: { min: 9, max: 15 },      // row endpoints resolved against the map
//   provenance: { fill: "author", opacity: "intent" },
//   fill: { color: "#22a06b", mode: "solid", opacity: 0.24 },
//   border: { color: "#22a06b", weight: 2 },
//   size: { radius: 4 },
//   icon: { glyph: "circle", markerColor: "#3388ff", markerColorOpacity: 100 },
//   label: { show: true, field: "name", collide: true },
// }
```

Every dimension is optional: `opacity`, `zoomRange`, `fill`, `border`, `size`,
`icon`, `label`. An absent dimension means the layer does not carry it. The value
is the EFFECTIVE style - the user's stored override when one exists, else the
author's declaration - and each dimension's `provenance` says which one won
(`author`, `declared`, `intent` or `none`). The snapshot aggregates the same
per-dimension readers the panel uses, so a host sees the numbers the panel
publishes; it is never a second source of truth.

The snapshot is not a read-back of the current paint: a third party that calls
the Leaflet layer's `setStyle` / `setIcon` / `setOpacity` directly is not
observable (Leaflet emits no style-change event), so the map paint stays
authoritative for what is actually drawn.

## Colour homes (single source)

Colour reading is split across three modules on purpose; each owns one rule and
nothing else normalizes colours:

- **`platform.color`** - hex parsing/normalizing (`normalizeHexColor`,
  `isHexColor`) and the alpha compose/parse pair. `ui` no longer re-exports
  `normalizeHexColor`; import it from `#platform/color`.
- **`core.leaflet.MARKER_COLOR_PRESET_HEX` / `markerColorHexOf`** - the
  awesome-markers preset table and the preset-name → hex mapping (also used by
  the declared `marker_color` reader and the panel row).
- **`core.leaflet.resolveChassisPaint`** - the author-chassis → declared
  `marker_color` → default-blue priority chain used by the panel's
  marker-colour row and the declared reader.

`readFeatureFillColors` stays the _declared per-feature author colour_ read
(explore output's `__folium_color`, used by fill Reset); it is not a paint
read and deliberately returns `null` for a feature without the property.
