# Declaration Guide

foliplus layers carry a per-layer `foliplus={...}` declaration namespace on
the layer itself. The namespace is a plain mapping of declaration keys; each
key tunes one aspect of how the layer behaves in a {class}`~foliplus.LayerControl`
panel — a visibility window, a folder, a value-based fill, a text label, a
filter, a border default, a marker chassis color or a marker icon pixel size.

Every key is **optional** and **additive**: a layer that declares nothing
behaves exactly as it did before the key existed. A declaration that is
present but unusable is never fatal — it warns once (a {class}`UserWarning`
de-duplicated per layer and key) and is ignored, so a typo shows a message
instead of taking the page down.

:::{note}

The namespace is read two ways. `zoom_range`, `folder`, `label` and
`filter` are normalized on the Python side into the panel's CONF facts
(`data[].zoomRange`, `data[].folder`, `data[].label` and `data[].filter`).
`fill`, `border`, `marker_color`, `icon_size`, `opacity`,
`icon` and `marker` are consumed by the JavaScript panel straight off
`layer.options.foliplus`; Python validates their shape and warns once at
collection time so a malformed declaration is reported where it was
written, and the JavaScript side owns the runtime verdict (for example the
marker-color preset vocabulary).

:::

## Writing a declaration

Declare the namespace on the layer at construction. With `geopandas`
`explore` the unknown `foliplus=` keyword is forwarded onto the layer's
options:

```python
import geopandas as gpd

gdf = gpd.read_file("data/gadm41_CHN_3_Shanghai.geojson")
gdf.explore(
    foliplus={
        "zoom_range": {"min": 8, "max": 12},
        "folder": "Basemap",
    },
)
```

A third-party or custom {class}`folium.map.Layer` subclass can declare the
same namespace two ways — the `foliplus=` keyword (forwarded into the
layer options) or the `layer.foliplus = {...}` attribute (folium's base
{class}`Layer` constructor never consumes `**kwargs`):

```python
layer.foliplus = {"folder": "Basemap"}
```

The attribute channel wins when present; the options channel is the fallback.

## Declaration keys

The recognized keys are:

<!-- declaration-keys-start -->
<!-- prettier-ignore -->
| Key | Python constant | Detail |
| --- | --- | --- |
| `label` | `DeclarationKey.LABEL` | {ref}`label` |
| `fill` | `DeclarationKey.FILL` | {ref}`fill` |
| `filter` | `DeclarationKey.FILTER` | {ref}`filter` |
| `border` | `DeclarationKey.BORDER` | {ref}`border` |
| `zoom_range` | `DeclarationKey.ZOOM_RANGE` | {ref}`zoom_range` |
| `folder` | `DeclarationKey.FOLDER` | {ref}`folder` |
| `marker_color` | `DeclarationKey.MARKER_COLOR` | {ref}`marker_color` |
| `icon_size` | `DeclarationKey.ICON_SIZE` | {ref}`icon_size` |
| `opacity` | `DeclarationKey.OPACITY` | {ref}`opacity` |
| `icon` | `DeclarationKey.ICON` | {ref}`icon_face` |
| `marker` | `DeclarationKey.MARKER` | {ref}`icon_face` |
<!-- declaration-keys-end -->

An unknown key warns once and is ignored:

```python
gdf.explore(foliplus={"fill_scheme": "Reds"})
# LayerControl: layer '...' declares unknown foliplus key 'fill_scheme';
#   expected one of ['border', 'fill', 'filter', 'folder', 'icon',
#   'icon_size', 'label', 'marker', 'marker_color', 'opacity', 'zoom_range']
#   - ignored
```

A `fill` / `label` / `filter` / `border` / `icon` / `marker` value that is
not a mapping also warns once and is ignored.

(zoom_range)=

## `zoom_range` — visibility window

Declares the zoom levels at which the layer is visible (inclusive). The layer
is hidden outside the window.

```python
gdf.explore(foliplus={"zoom_range": {"min": 8, "max": 12}})
```

**Shape**: a mapping with exactly two keys, `min` and `max`, both integers
(the `min`/`max` endpoints may be a numpy or pandas integer scalar). Both
are required; `min <= max`.

**Behavior**: the layer is visible between `min` and `max` inclusive.
A user's stored range always wins over the declaration. When the declaration
is unusable (a non-integer endpoint, an inverted range, an unknown key), it
warns once and is ignored — the visibility policy stays unconstrained.

(folder)=

## `folder` — layer folder

Declares the folder (role) name the layer's panel row groups into.

```python
gdf.explore(foliplus={"folder": "Basemap"})
```

**Shape**: a non-empty string, at most 64 Unicode code points after
normalization.

**Behavior**: the layer's row appears inside the named folder. Two layers
declaring the same folder name in the same role are grouped into one folder —
a grouping intent, never a conflict. Folder names group case-insensitively
after whitespace folding, so `"Basemap"`, `"basemap"` and `"BASE MAP"`
land in one folder; the folder keeps the first spelling it saw. A folder keeps
its group row after its last layer is removed.

**Root-only.** A folder can only be declared on a top-level layer. A container
layer (`FeatureGroup` / `LayerGroup`) declaring `folder` would put a group inside
a folder, and a layer that already sits inside a container would put a folder
inside a group — both are ignored with a one-time warning naming the layer and
the reason. The declaration channel therefore cannot create folder nesting; the
data model still renders author-built container nesting, read-only.

Membership is declared per layer and nowhere else. The control-level
`folders=` option (see {ref}`folders`) declares a folder's **defaults** — its
display name and whether it starts folded — and never moves a layer into a
folder. A `folders=` entry whose name no layer claims warns once
(deduplicated, attributable to the typo) and has no visible effect: no row is
created for it.

A non-string, blank or over-long name warns once and is ignored — the layer
stays at the role root.

The layer-level declaration has a control-level sibling: HeatmapControl and
MeasureControl accept a folder= argument (their layer registers with the
declaration, so a new page already places it inside the folder). The same
priority applies — a user drag to another folder (persisted) wins over the
declaration.

(folders)=

## `folders` — central folder defaults

`LayerControl(folders=...)` declares a folder's **defaults**: its display name
and whether it starts folded. It is a different channel from the per-layer
`folder` key, and the split is deliberate:

| Channel                               | Owns                                                                        | Does not do                                              |
| ------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------- |
| `foliplus={"folder": ...}` on a layer | **membership** — which folder the layer's row groups into                   | set the folder's default folded state                    |
| `LayerControl(folders=...)`           | **metadata** — the folder's display name and default folded state, per role | create a folder, move a layer into one, or order folders |

A complete example — declare the folders once, then put each layer in one:

```python
import folium
import geopandas as gpd
from foliplus import LayerControl

# 1. Membership: each layer names its own folder. These are the only
#    declarations that put a row inside a folder. GeoPandas' explore is the
#    repo-wide layer-adding convention: build the map first, then pass m= to
#    every explore call to append the layer.
m = folium.Map(location=[31.2, 121.5], zoom_start=10)
gdf_basemap.explore(m=m, foliplus={"folder": "Basemap"})
gdf_roads.explore(m=m, foliplus={"folder": "Transport"})
gdf_pois.explore(m=m, foliplus={"folder": "Facilities"})

# 2. Central declaration: folder metadata only — name + default folded state.
#    Keyed by role, because a base folder and an overlay folder may share a name.
LayerControl(
    folders={
        "base": [{"name": "Basemap", "folded": False}],
        "overlay": [
            {"name": "Transport", "folded": True},
            {"name": "Facilities", "folded": False},
        ],
    }
).add_to(m)
```

**Shape**: a mapping keyed by role (`"base"` / `"overlay"`), each value a list
of entries. An entry is `{"name": <str>, "folded": <bool>}`; only `name` is
required (a non-empty string, at most 64 Unicode code points after
normalization), `folded` defaults to `False` (expanded). v1 understands those
two keys only — an unknown key rejects the whole entry with a one-time warning.
Declarations of the same name within one role merge: the display name keeps the
first spelling, `folded` is last-wins.

**Behavior**:

- A folder that layers claim but `folders=` does not mention still exists — it
  simply starts expanded (the built-in default).
- A `folders=` entry no layer claims warns once and creates no row: there is no
  folder to apply the default to.
- The default folded state is the middle of a three-level chain: built-in
  (expanded) < author default (`folders=`) < user override (the persisted fold
  state). A user's manual fold **or expand** wins over the author default, and
  Reset clears the user override back to the author default.
- `folders=` does not order folders. A folder's block sits at its first member
  layer's registration position; a user's drag order wins afterwards.

### Group rows are one row, not a tree

A `FeatureGroup` or `LayerGroup` renders as a **group container row**: a
row with a group glyph and a visible-of-total child count. The count reads
"shown / total" and tracks the children's own visibility, not the group's
single toggle.

The container does **not** expand into its children in the panel: the row has
no chevron, and a child layer keeps its own row where folium put it. Focus on
the container row fits the map to the group as a whole and raises every child
pane together, so a group that spans several layers focuses in one step.

:::{note}

The container row disables its own Style and Filter entries: those apply to
individual layers, and the group is only a container. The group's declaration never
supplies Style or Filter to its children; declare them on the child layer itself.

:::

### Declarations belong to the layer that carries them

A `foliplus={...}` block describes **one layer** — the layer it is written on. The
panel is built from one row per layer, and a row reads its declaration from its own
layer only. Nothing is inherited, nothing is looked up in a nested container.

That matters for containers. A `FeatureGroup` (or any other container layer) is its
own row, so its row reads only the block written on the group itself. Both cases, in
one runnable map:

```python
import folium
from foliplus import LayerControl

stations = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {"name": "Station A"},
            "geometry": {"type": "Point", "coordinates": [121.5, 31.2]},
        }
    ],
}

m = folium.Map(location=[31.2, 121.5], zoom_start=10)

# 1. The group's own block: the Stations group row carries a zoom_range.
#    (Not a folder — folders are root-only, see the folder section above.)
declared = folium.FeatureGroup(
    name="Stations", foliplus={"zoom_range": {"min": 10, "max": 14}}
)
folium.GeoJson(stations, name="Station").add_to(declared)
declared.add_to(m)

# 2. A child's block: this label belongs to the Station 2 child, not to its group row.
inherited = folium.FeatureGroup(name="Another Group")
folium.GeoJson(
    stations, name="Station 2", foliplus={"label": {"field": "name"}}
).add_to(inherited)
inherited.add_to(m)

LayerControl().add_to(m)
```

Declarations are read from the layer they are attached to: the `zoom_range` above
describes the **Stations** group row, while the `label` block belongs to the **Station 2**
child. The **Another Group** container row inherits nothing from it, and the child block is
not reported as a mistake.

The example builds its layers by hand only because it must show a container, and so
that it runs as written. With several layers on one map, start with
`m = folium.Map(...)` and add each of them with `explore(m=m, ...)`; with a single
layer, `gdf.explore(foliplus=...)` builds its own map. Only a container row needs
a hand-built `FeatureGroup`:

```python
# gdf_stations: your existing GeoDataFrame
m = folium.Map(location=[31.2, 121.5], zoom_start=10)
gdf_stations.explore(m=m, foliplus={"label": {"field": "name"}})  # ordinary layer
folium.FeatureGroup(
    name="Stations", foliplus={"zoom_range": {"min": 10, "max": 14}}
).add_to(m)  # container row
```

`explore` forwards its extra keywords to the `folium.GeoJson` it creates, so
`foliplus=` lands on that layer; it does not construct a container layer, which is
why a container example cannot be written with `explore` alone.

**Behavior**:

- A container row's facts come from the container's own block — its `label`,
  `filter`, `zoom_range` and other keys describe the container row, never its
  children. `folder` is the one exception: folders are root-only (see
  {ref}`folder`), so a container's `folder` declaration is ignored and warns once.
- A child layer's declaration stays with the child. Its other keys are simply
  never read — the child contributes no row to the container's block, so nothing
  is hoisted and nothing is reported as an error. (A layer that is also mounted
  at the root keeps its own root row, but the container declaration is still not
  hoisted.) Its own `folder` declaration is the one exception: the
  collection walk still sees that the child sits inside a container, so it is
  ignored with a one-time warning, exactly like a container's own `folder`.
- To declare something for the container row, write it on the container constructor.
  `FeatureGroup`, `LayerGroup` and `GeoJson` all forward `foliplus=...` into the
  layer, the same way `explore` does.
- This is deliberate. Downward inheritance would let a single declaration affect two
  independently addressable rows, which is exactly the double-sourced state this
  declaration pass removes. A page that relied on a child declaration reaching its
  container must move the block onto the container.

(fill)=

## `fill` — value-based or solid fill

Declares the layer's fill default: either a value-based classification or a
single solid color with an opacity.

```python
# value-based fill: classify each feature by a field and paint it from a palette
gdf.explore(foliplus={"fill": {"field": "score", "scheme": "Reds"}})

# solid fill: one color (and optional opacity) for the whole layer
gdf.explore(foliplus={"fill": {"mode": "solid", "color": "#ff0000", "opacity": 0.6}})
```

**Shape**: a **flat** mapping. A declaration names at most one mode: naming
`field` means value-based fill, naming `color` / `opacity` means solid
fill, and `mode` says which one explicitly — `"solid"`, `"value"` or
`"original"`. Naming neither a field nor a color/opacity nor a mode drops
the declaration. The old nested `fill.ramp` shell is cancelled — it is now
an unknown key and ignored with a one-time warning.

| Key       | Default                                                          | Meaning                                  |
| --------- | ---------------------------------------------------------------- | ---------------------------------------- |
| `mode`    | inferred: `value` from `field`, `solid` from `color` / `opacity` | `"solid"` / `"value"` / `"original"`     |
| `field`   | required for value mode                                          | the feature property to classify         |
| `kind`    | inferred from the layer's own values                             | `numeric` / `category`                   |
| `method`  | `jenks`                                                          | `jenks` / `quantile` / `equal` / `heads` |
| `classes` | `6`                                                              | integer from 2 to 9                      |
| `scheme`  | `Viridis` (`Set3` for a category)                                | palette name                             |
| `color`   | the author's own color                                          | solid-mode fill color (CSS hex)         |
| `opacity` | the author's own opacity                                         | fill opacity from 0 to 1, on every mode  |

**Behavior**: a value declaration classifies each feature by the field at
load — it does not flatten the layer to a single color. A solid declaration
paints the one color and opacity at load instead, and the solid row opens on
those values. The panel row opens on the declaration and Reset returns to it.
A user's stored mode always wins. When the declaration is invalid, it degrades
key by key (each rejected key warns once, the rest survives); a declaration
that contradicts itself (a value field with a solid color, or the reverse)
drops whole. A declaration whose value column the data no longer offers steps
aside whole and falls back to the per-feature paint / built-in.

Value-based fill needs an areal geometry. Polygons, MultiPolygons, Rectangles
and circles repaint by value; a PolyLine takes a stroke color instead; a
marker is an icon and has no fill to repaint.

(label)=

## `label` — text labels

Declares the layer's feature text labels.

```python
gdf.explore(foliplus={"label": {"field": "name", "is_collision_avoided": False}})
```

**Shape**: a mapping. `field` names the property to label; declaring it
turns the labels on. The optional keys:

| Key       | Default                    | Meaning                                       |
| --------- | -------------------------- | --------------------------------------------- |
| `format`  | `auto`                     | `auto` / `int` / `comma` / `percent`          |
| `color`   | `#ffffff`                  | hex only; `#rgb` normalized to `#rrggbb`      |
| `size`    | `11` px                    | clamped to 6-32 px                            |
| `is_collision_avoided` | page-level `is_label_collision_avoided` | whether labels take part in overlap avoidance |
| `is_shown`    | `True` once field declared | explicit on/off                               |

**Behavior**: declaring a field turns the layer's labels on (the built-in
default is off). An explicit `is_shown: false` names a field for the panel's
starting point while keeping the map clean. Labels from different layers never
avoid each other — the layers are stacked, so an upper layer simply covers the
lower one's; the style panel overrides this per layer.

The declaration applies to the layer that carries it, and only to that layer's
row: a container row does not inherit a child's `label` block, and a child does
not inherit its container's. To give a layer inside a container its own label
defaults, declare them on that layer (see the container example above).

The block is normalized once on the Python side and the panel reads the
normalized record from CONF (not the raw namespace). A wrong type, an unknown
key or an unknown `format` warns once and is ignored; a `color` that is not a
hex warns and is ignored (a valid `#rgb` is expanded to `#rrggbb`); a `size`
outside 6-32 px warns and is clamped into that range. The rest of the block
still applies — one bad key does not discard its valid siblings.

(filter)=

## `filter` — value filter

Declares a filter the layer starts with: only features inside the range (or in
the value list) are shown.

```python
# numeric range
gdf.explore(foliplus={"filter": {"field": "pop", "min": 100, "max": 1000}})

# categorical enum
gdf.explore(foliplus={"filter": {"field": "cat", "values": ["A", "B"]}})
```

**Shape**: a mapping with a required `field` (a non-empty string naming a
feature property) plus exactly one of the two forms:

| Form  | Keys                         | Meaning                             |
| ----- | ---------------------------- | ----------------------------------- |
| range | `min`, `max`                 | only values in [min, max] are shown |
| enum  | `values` (a list of strings) | only values in the list are shown   |

**Behavior**: the layer starts filtered. A declaration without a usable
`field`, with both `values` and `min`/`max`, or with an empty list
warns once and is ignored — the layer starts unfiltered, never
filtered-to-empty. An inverted range (`min > max`) is also ignored.

:::{note}

An `enum` filter's value names are not validated in Python — the runtime
(the JavaScript reader) is the one that rejects an unknown name, so a typo
in `values` surfaces at runtime rather than at declaration time.

:::

(border)=

## `border` — border default mode and stroke

Declares the border mode default for the layer, and the solid stroke's color
and width: the panel and the map read them as read-time defaults under the
user's stored choice.

```python
# follow the fill mode (the author's border follows whatever the fill does)
gdf.explore(foliplus={"border": {"mode": "follow_fill"}})

# value mode: paint the border by a field
gdf.explore(foliplus={"border": {"field": "score"}})

# solid stroke: one color and width for the whole layer
gdf.explore(foliplus={"border": {"mode": "solid", "color": "#ff0000", "weight": 3}})
```

**Shape**: two declaration shapes converge to one canonical form:

| Form       | Keys                                                                       | Meaning                         |
| ---------- | -------------------------------------------------------------------------- | ------------------------------- |
| mode-shell | `mode`: `"follow_fill"` / `"value"` / `"solid"` / `"original"`             | explicit mode                   |
| flat       | `field` (implicit value mode), or `color` / `weight` (implicit solid mode) | shorthand for the matching mode |

`mode`, when present, is authoritative: a `mode` + `field` combination
(or a solid `mode` + `color` / `weight`) is contradictory and invalid.
A `follow_fill` shell never carries a field; a `value` mode requires a
field; `color` is a solid-mode value (CSS hex) and `weight` is a positive
stroke width in pixels that rides every mode.

**Behavior**: a usable declaration paints the border in the declared mode by
default — a solid declaration's `color` / `weight` are also the border
row's read-time defaults, so Reset returns to them. When the declaration is
invalid it warns once and is ignored — the border stays on its derived
default (original/solid). The flat value form reuses the same schema as
`fill` (`field` plus optional `method` / `classes` / `scheme` /
`kind`).

(marker_color)=

## `marker_color` — marker chassis color

Declares the marker chassis color: either one of the 19 awesome-markers sprite
preset names, or a CSS hex.

```python
gdf.explore(foliplus={"marker_color": "red"})
gdf.explore(foliplus={"marker_color": "#00A6A6"})
```

**Shape**: a non-empty string naming one of the 19 preset chassis colors
(`red`, `darkred`, `lightred`, `orange`, `beige`, `green`,
`darkgreen`, `lightgreen`, `blue`, `darkblue`, `lightblue`,
`purple`, `darkpurple`, `pink`, `cadetblue`, `white`, `gray`,
`lightgray`, `black`), or a CSS hex (`#rgb` / `#rrggbb`).

**Behavior**: the marker chassis paints in the preset color, or directly in a
declared hex (`#rgb` is expanded to `#rrggbb` and lowercased). A non-string or
blank name warns once and is ignored. Whether a name is one of the runtime's
presets (or a valid hex) is the JavaScript reader's verdict — an unknown preset
name or a malformed hex warns once and degrades to the derived default (the
panel's built-in blue), never an unvalidated color.

A hex is distinct from the folium `Icon(color='#00A6A6')` kwarg (folium
`>=1.0.0`; earlier releases only accept the preset names and warn on a hex):
that kwarg paints the author's icon directly, while `marker_color` is the
`foliplus={}` declaration read-time default a panel pick and Reset return to.
When both are present the author's painted color wins (the declaration is the
lower-priority default).

:::{note}

The authoritative preset list lives in `markerColorPreset.ts`
(`foliplus/js/core/leaflet/`) — this page lists it for readability and
drifts if the runtime set changes.

:::

(icon_size)=

## `icon_size` — marker icon pixel size

Declares the marker icon pixel size (the whole-icon box edge the marker
construction scales to).

```python
gdf.explore(foliplus={"icon_size": 50})
```

**Shape**: a positive whole number of pixels.

**Behavior**: the marker icon scales to the declared size. A non-integer,
non-finite, zero, negative or boolean value warns once and is ignored — the
marker keeps its built-in pixel size rather than scaling to a value the author
never saw validated. folium's {class}`Icon` exposes no pixel-size channel, so
this is a foliplus-only declaration the JavaScript runtime scales the marker
icon by.

(opacity)=

## `opacity` — whole-layer opacity

Declares the whole-layer opacity (a 0-1 float, the unit Leaflet's opacity
options use) as the **read-time default** the panel opacity slider starts at
and Reset returns to. It is not a draw override: folium's own `opacity=`
keyword remains the author's draw value and is read first, so the two channels
never fight — a layer that declares both draws the folium value but shows the
declared one in the panel.

```python
gdf.explore(foliplus={"opacity": 0.6})
```

**Shape**: a number from 0 (fully transparent) to 1 (fully opaque). A bool, a
non-finite value or a value outside the closed interval warns once and is
ignored — the panel keeps its derived default rather than showing a value the
author never saw validated.

```{note}
Like the `icon` / `marker` face declarations below, this is a channel where a
declared value is NOT painted: the layer is already drawn with the author's `opacity=`.
The declaration is a UI default for the panel's slider.
```

(icon_face)=

## `icon` / `marker` face — glyph, color and alpha

The `icon` face declaration sets the marker **icon face** as read-time defaults:
`glyph` (a FontAwesome name), `color` (a CSS hex for the glyph) and
`color_opacity` (a 0-100 integer percent, the glyph alpha). The `marker` face
declaration carries the **chassis** alpha only (`color_opacity`); the chassis
color is the `marker_color` key's business.

One canonical spelling per stack, and the wire spelling is version-dependent. The
canonical record key of a multi-word sub-key is unique per stack: the Python side
normalizes to the snake `color_opacity` (the library's Python key, what the live
Python object carries), the JS panel reader to the camel `colorOpacity` (its
canonical/panel key). folium's `tojavascript` writes the wire form the JS reader
sees, and that wire spelling depends on the folium version: 0.16+ recursively
camelizes every dict key (nested included), so the author's snake `color_opacity`
reaches the JS panel reader as `colorOpacity`; 0.15.x keeps the nested keys
snake, so the same declaration reaches it as `color_opacity`. The JS reader
therefore accepts **both** wire spellings and normalizes either to `colorOpacity`;
the Python side accepts **one** (the author writes snake), and the cross-stack
contract is the snake → camel mapping folium makes. The camel `colorOpacity`
author input is no longer accepted on the Python side (**Breaking**): it warns as
an unknown sub-key and is dropped. The accepted sub-keys are exactly (the
canonical spelling first):

| Face     | Sub-key         | Type         | Meaning                                      |
| -------- | --------------- | ------------ | -------------------------------------------- |
| `icon`   | `glyph`         | str          | FontAwesome glyph name.                      |
| `icon`   | `color`         | str (`#hex`) | Glyph color.                                 |
| `icon`   | `color_opacity` | int 0-100    | Glyph alpha (the one Python spelling; the wire form is `colorOpacity`). |
| `marker` | `color_opacity` | int 0-100    | Marker chassis alpha (the one Python spelling; wire `colorOpacity`). |

This table is the one source of the face sub-key vocabulary; the Python reader
accepts the single snake spelling and the JS reader accepts both wire spellings
(camel canonical + snake on old folium), so a declaration the author writes in
Python always reaches the JS panel through folium's snake → camel rewrite — and
the JS panel still sees it on an old folium that keeps the snake wire.

```python
gdf.explore(
    foliplus={
        "icon": {"glyph": "star", "color": "#ff0000", "color_opacity": 60},
        "marker": {"color_opacity": 40},
    }
)
```

Like the whole-layer `opacity` these are **read-time defaults** (the row
starts there and Reset returns to it), never draw overrides: the glyph and
color drawn on the map are what the author's {class}`folium.Icon` paints
until the user writes one — a declared value is not re-painted on attach. A
user's panel pick always wins over the declaration; a declaration beats the
author's drawn value in the panel row and reset chain.

**Shape**: a malformed sub-key warns once and is **dropped alone** (its valid
siblings survive); a non-mapping face warns once and is ignored. An unknown
sub-key warns too, naming the accepted ones — so a typo never passes silently.
The spelling rule is one rule on both stacks: a string value is trimmed before
it is validated (a padded `" star "` / `" #ff0000 "` is the same declared
value), and the trim set is the **union** of the two hosts' whitespace sets
rather than either host's default — the C0 controls U+0009-U+000D, the separators
U+001C-U+001F and U+0085, U+0020, U+00A0, U+1680, U+2000-U+200A, U+2028/U+2029,
U+202F, U+205F, U+3000 and U+FEFF (a BOM pasted from a CSV). That union is what
makes a value pasted from rich text or CJK input accepted identically on both
stacks; it is the only trim on the color path (no host `strip()` follows it). A
declared `null` sub-key value is unusable and warns on both sides, never
silently "not declared". A sub-key has one author spelling on the Python side, so a declaration dict
cannot carry it twice there — the reader still warns defensively if a
programmatically-built dict repeats a key, and the first occurrence decides. The
JS reader accepts two wire spellings, so a rendered face carrying both (a camel
and a snake sub-key) is a duplicate: the first wins and the second warns.
Every warning names its layer, so a console line or a Python `UserWarning` locates
the authoring layer.

```python
gdf.explore(foliplus={"icon": {"colour": "#ff0000"}})
# LayerControl: layer '...' declares foliplus['icon']['colour'] as an unknown
#   icon sub-key 'colour'; expected one of ['glyph', 'color', 'color_opacity'] - ignored
```

A `glyph` must be a non-empty string, a `color` a `#rgb` / `#rrggbb` hex,
and a `color_opacity` a whole number from 0 to 100; a value of the wrong shape
warns once, is dropped, and leaves the rest of the face in effect.

(icon_source)=

## Icon source (glyph / URL / divIcon shape)

The marker **icon source** — the shape drawn on the map — is declared on the
marker's own {class}`folium.Icon` (or a Leaflet {class}`L.divIcon`). The
panel reads it as the layer's "author icon" and offers three sources:

The glyph, its color and its alpha can ALSO be declared as read-time
**panel defaults** in the `foliplus` namespace ({ref}`icon_face`); the
drawn source above stays the look on the map until the user writes a panel
value, and Reset returns to the declared default when one exists.

### Glyph

The FontAwesome glyph name, written as the icon's glyph name:

```python
import folium

gdf.explore(icon=folium.Icon(icon="star", prefix="fa-solid"))
```

The panel renders the glyph under the author's prefix
(`leaf.options.icon.options.prefix`), falling back to the panel family. A
syntactically invalid glyph name is surfaced (never silently read as
"Original").

### URL

A remote or inline raster image, written as the icon's URL:

```python
gdf.explore(icon=folium.Icon(icon="https://example.com/pin.png"))
```

The URL is accepted on a strict whitelist — `https?://` and
`data:image/(png|jpeg|gif|webp);base64,`. SVG is excluded on purpose
(`data:image/svg+xml` can carry script), as are `data:text/html` and
`javascript:`. A non-matching URL is ignored (the panel degrades to the
FontAwesome glyph), never rendered at all.

:::{note}

The whitelist regex lives in `iconSource.ts` (`foliplus/js/core/leaflet/`) —
this page states the policy; the code owns the exact pattern.

:::

### divIcon shape

An authorized shape class name, written as a Leaflet divIcon:

```python
import folium
from folium.plugins import Marker

Marker(
    location=[31.2304, 121.4737],
    icon=folium.Icon(divIcon_class_name="foliplus-shape-pin"),
)
```

Only two shape keys are whitelisted — `pin` and `square` — mapped to their
registered CSS class names. Any other class name degrades to the FontAwesome
glyph, never an arbitrary CSS class.

The panel's icon picker exposes all three sources; a URL source hides the
color rows (an `<img>` cannot inherit color, and the divIcon paints only
its plain-text glyph).
