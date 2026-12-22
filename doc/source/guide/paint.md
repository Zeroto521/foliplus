# Layer style read

See {doc}`layer-api` for the full LayerAPI surface and {doc}`public-api` for
the entry points.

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

## Actual paint: `getPaint(id)`

`LayerAPI.getPaint(id)` is the read-back the style snapshot is not: it walks
the registered layer's live leaves and reports the paint they are drawing.
`null` means the id is not registered; the lightweight stub, which has no
registry, answers `null` for every id. A registered carrier that paints no
colour (a tile layer, a grid layer, an empty group) answers the empty paint
`{ kind: "none", color: "", border: "", opacity: 1, multicolor: false, colors: [] }`.

```js
map.foliplus.LayerAPI.getPaint(id);
// {
//   kind: "areal",          // "areal" | "line" | "marker" | "mixed" | "none"
//   color: "#22a06b",       // the primary colour the leaves paint
//   border: "#111111",      // the first stroke colour
//   opacity: 0.24,          // paired with the primary colour
//   multicolor: true,       // colors.length > 1
//   colors: ["#22a06b", "#72b026"], // every distinct primary colour, sorted
// }
```

Each leaf is read once, from its live Leaflet options:

- **areal** (Polygon / Circle / CircleMarker and any fill-capable path): the
  fill and its `fillOpacity`. A fill switched off or fully transparent falls
  back to the stroke at the stroke's own opacity, because the outline is then
  the only paint. A blank fill colour is the stroke, which is what Leaflet
  paints.
- **line** (a `setStyle` leaf the areal rule does not claim): the stroke colour
  and the stroke opacity.
- **marker**: the chassis the icon paints - the live `markerColor` (camel
  spelling folium renders, snake spelling for hand-built icons) through the
  preset/hex mapping, else the shared chassis chain **author icon → author
  declared `marker_color` → awesome-markers default blue** - and its
  `markerColorOpacity`.

The summary collapses the leaves: `kind` is the shared face, `mixed` when the
faces disagree; `colors` is sorted so two reads of the same tree compare equal.
Unlike `getStyle`, which reports the resolved declared / intent values, this
read sees direct third-party writes. Two limits are honest: the whole-layer
opacity factor is not applied to a leaf's colour, and a panel marker-opacity
write rides the mounted icon element rather than the icon options, so the read
reports the icon-declared alpha (`getStyle` reports the intent).

A direct `setOpacity()` on a marker updates the marker's own option, not the
icon's `markerColorOpacity`, so this read keeps reporting the icon-declared
alpha. A delegated component surface is read the same way: Heatmap paints its
aggregation on its own canvas, so with no readable leaf paint it answers the
empty `none` paint rather than a fabricated colour; Measure draws ordinary
Leaflet vectors, so its carrier reports their fill/stroke like any other vector
layer.

The walk is O(leaves) on every call and is not cached: read it on demand (a
panel open, a legend refresh), never per frame or per pointer event.

Visibility is not applied: a hidden or folded layer still reports its carrier
paint - use `getVisibility(id)` for whether it is on screen. A legend must not
go blank when a layer is toggled off.

## Historical note

An experimental, internal `core.layer` paint read (`readLayerPaint`,
`readLeafPaints`, `observePaint`) existed on the development line and was
removed by the dead-export cleanup. It never shipped in a git tag and was never
a documented `LayerAPI` contract. The official actual-paint read is now
`LayerAPI.getPaint(id)`. The low-level `core.layer.readLayerPaint(layer, opts?)`
helper is exported again because the control runtime consumes it, but it is an
internal implementation seam with no compatibility promise. The old
`observePaint` aggregate (paint + style source + visibility factors) is not
restored: compose `getPaint(id)`, `getStyle(id)` and the caller's own
visibility read instead. `readLeafPaints` stays internal.

## Colour homes (single source)

Colour reading is split across three modules on purpose; each owns one rule and
nothing else normalizes colours:

- **`platform.color`** - hex parsing/normalizing (`normalizeHexColor`,
  `isHexColor`), the paint-colour spelling (`paintColorOf`: hex normalized,
  named colours passed through) and the alpha compose/parse pair. `ui` no
  longer re-exports `normalizeHexColor`; import it from `#platform/color`.
  `paintColorOf` normalises hex spellings only: `red` and `#ff0000` stay two
  distinct primary colours, so `multicolor` is a spelling-level flag.
- **`core.leaflet.MARKER_COLOR_PRESET_HEX` / `markerColorHexOf`** - the
  awesome-markers preset table and the preset-name → hex mapping (also used by
  the declared `marker_color` reader and the panel row).
- **`core.leaflet.resolveChassisPaint`** - the author-chassis → declared
  `marker_color` → default-blue priority chain used by the panel's
  marker-colour row and the declared reader.

`readFeatureFillColors` stays the _declared per-feature author colour_ read
(explore output's `__folium_color`, used by fill Reset); it is not a paint
read and deliberately returns `null` for a feature without the property.
