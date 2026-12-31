# Event bus

{currentmodule} foliplus

foliplus controls do not wire directly to each other's internals. They
communicate through a single per-map **event bus** exposed at
`map.foliplus.events`, so a control can react to another control's state
without holding a reference to it. This page is the catalog of the events the
bus publishes and how to subscribe.

`map.foliplus.events` is the **public read-only subscription façade**: it
exposes `on`, `off`, `hasListeners`, `revision`, `eventCount` and
`listenerCount`, and never `emit` or `publish`. Subscribers (first-party and
third-party alike) use that façade. Producers are owner capabilities: a
first-party control receives one from `BaseControl`/`defineControl`, and a
third-party owner claims a namespace with `map.foliplus.registerOwner`
(see {ref}`event-owner-registration`). The bus itself stays internal; a plugin
that needs to announce a content change calls `LayerApi.notifyDataChanged(id)`
instead of emitting. The mounted `events` field is classified PUBLIC_READ by
the mount-face guard.

The page-level entry point is {doc}`public-api`; this page owns
`map.foliplus.events`.

## Why an event bus

The bus is the decoupling point between controls on the same map. Instead of
one control calling another's method, the producer _publishes_ a named event
and any subscriber _listens_. The three reasons foliplus routes cross-control
communication through it:

- **Component decoupling.** A control never imports another control. LayerControl
  does not know HeatmapControl exists; it only knows the event name. A control
  can be added or removed without recompiling the others.
- **Cross-control coordination.** The panel, the measure tool, the heatmap and
  the export tool coordinate through events: the heatmap re-scans when
  LayerControl reports a layer change, LayerControl's label layer refreshes
  before an export, the mode registry tells every control who currently owns
  the map.
- **One shared vocabulary.** Every event name starts with `foliplus:` and then
  follows a `<domain>:<action>` shape (`foliplus:layer:style-changed`,
  `foliplus:export:started`), so the name alone tells you which part of the
  system published it and what happened.

The bus is **per-map**. Two maps on one page have independent buses, and a
listener on one map never hears another map's events.

:::{note}
The bus is a **JavaScript-side API**. There is no Python-side event hook:
`map.foliplus.events` exists only after the foliplus runtime has loaded in
the browser, and the Python object you build (`LayerControl()`) has no
`on` method. To observe events you add a small JS snippet to the map's
HTML or a custom JS block (see {ref}`event-bus-listen`).
:::

(event-bus-listen)=

## Subscribing

Subscribe with `map.foliplus.events.on(name, handler)`. The handler receives
the payload (an object, or nothing for a void event) and, as a second argument,
the delivery metadata whose `origin` field answers _who initiated the event_
when the producer declared one.

```javascript
const off = map.foliplus.events.on("foliplus:layer:style-changed", (payload, meta) => {
  // payload: { id: string }
  console.log("style changed for layer", payload.id);
});

// later, to stop listening:
off();
```

The handler runs **synchronously** in the same tick as the publish, before the
next animation frame. `on` returns an unsubscribe function, so a subscriber
that adds a listener from a page-level script should store it and call it when
the listener is no longer needed.

:::{note}
The events in `map.foliplus.layerApi.capabilities.events` are the
**stable public API** — their names are part of the public contract and only
grow. The other events in the catalog are internal: they may be renamed,
removed or change behavior without a version bump. The **payload fields are
implementation details**: they are documented here for the current release,
but a consumer should treat a payload it does not recognize as opaque and
should not assume a field it does not see. If you need a value that is not
in the payload, read it from `map.foliplus.layerApi` or the owning control
rather than reconstructing it.
:::

(event-owner-registration)=

## Registering an event owner

Subscribing needs no registration. Producing a component-owned or custom
event needs one owner namespace per component type:

```javascript
const owner = map.foliplus.registerOwner(
  { namespace: "com.acme.foliplus-heatmap", displayName: "Acme Heatmap" },
  { events: true },
);
const producer = owner.events;
producer.declare({ channel: "legend-ready", payload: "json" });
producer.produce("legend-ready", { bins: 5 });
// Idempotent; after the last handle is disposed, this producer is inactive.
owner.dispose();
```

`registerOwner(descriptor, needs)` is the neutral owner API; `events` is one
capability it may attach. It returns `{ identity, events?, dispose }`, never
accepts an owner id and never exposes the registry. `identity` is
`{ ownerId, namespace }`: the namespace is the stable declaration, while the
owner id is allocated per map, is monotonic and is never reused. Instances of
one provider share the identity and its reference count when the claim is
`multi`, which is the public default; the last `dispose` leaves a tombstone and
invalidates every old handle. A descriptor may declare
`multiplicity: "single"`: the first registration then owns the namespace and a
second one is refused with an `OwnerAlreadyMountedError` before it mounts. Every
first-party control gets `single` from `defineControl` unless it explicitly opts
into `multi`, and a `multi` opt-in must carry real per-instance identity
(storage key, overlay/DOM id, mode key). A new registration may then reuse the
namespace with a new owner id. Persistent data keyed by the namespace survives
that reload.

### Namespace rules

- A namespace is one or more dot-separated segments:
  `[a-z][a-z0-9-]*`, at most **64** characters in total. It is fully
  lower-case and never contains `:`. Upper case is rejected, not folded.
- `foliplus` as the first segment is reserved: public owners and ordinary
  `BaseControl`/`defineControl` entries are refused; only core's internal
  owner authority may use it. Third-party namespaces use their
  package/reverse-DNS identity, for example `com.acme.foliplus-heatmap`.
- A channel is a local name, `1-48` characters:
  `[a-z][a-z0-9-]*(?::[a-z0-9-]+)*`. The wire name is
  `${namespace}:${channel}`, at most **128** characters. Because a namespace
  cannot contain `:`, the first colon always separates owner from channel.
- Namespace uniqueness is a **global convention** (reverse-DNS or package
  name), not something an offline runtime can verify. Within one map, two
  active providers claiming the same namespace are refused with both display
  names in the diagnostic. Different maps have independent registries.

Custom events are notifications. Their handler failures are recorded like
any other notification and cannot interrupt the producer's local work.

### Ownership matrix

| Owner                | Events                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| core only            | `LAYER_SHOWN_CHANGED`, `LAYER_MEMBERSHIP_CHANGED`, `LAYER_VISIBILITY_INTENT_CHANGED`, `LAYER_VIEW_CHANGED`, `LAYER_CONTENT_CHANGED`, `LAYER_STYLE_CHANGED`, `LAYER_FILTER_CHANGED`, `LAYER_RETIRED`, `LAYER_DELETED`, `MODE_CHANGED`, `CONTROL_ATTACHED` |
| component capability | `EXPORT_STARTED`, `EXPORT_FINISHED`, `CONTROL_OVERLAY_CLEAR`                                                                                                                                                                                             |
| third-party custom   | `${namespace}:${channel}` after `declare`                                                                                                                                                                                                                |

Owner and producer diagnostics carry a `[ControlIdentity]` or
`[EventProducer]` prefix. A terminal subscriber failure is wrapped once at the
producer boundary with the original error preserved as `cause`.

## Event catalog

| Event name                                 | Policy       | Payload and when it fires                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `foliplus:layer:shown-changed`             | terminal     | `{ id, kind }` — a registered layer's **effective** shown face changed: the carrier (Leaflet map membership or canvas HIDDEN) landed a write after policy (focus, zoom range) was applied. The user's own choice is a separate channel (see `foliplus:layer:visibility-intent-changed`).                                                                                                                                                                                                                                                                                                                            |
| `foliplus:layer:membership-changed`        | terminal     | `{ id, kind }` — a layer joined, left or re-attached to the registry/map set (register, unregister, late re-attach). A reorder is not a membership change: it publishes only the `foliplus:layer:view-changed` order hint.                                                                                                                                                                                                                                                                                                                                                                                          |
| `foliplus:layer:visibility-intent-changed` | terminal     | `{ id, kind, intent: { isVisible } }` — the user's stored visibility choice moved, independent of whether the effective shown face also changed. Fires from the core commit's intent diff, so every write path (API, panel checkbox, bulk toggle) reaches the bus through one point.                                                                                                                                                                                                                                                                                                                                |
| `foliplus:layer:retired`                   | terminal     | `{ id }` — a layer left the registry through the generic teardown (`unregisterLayer`); the id stays registerable. Never read it as "the user deleted this".                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `foliplus:layer:deleted`                   | terminal     | `{ id }` — the user deleted a component-owned layer from the panel (`deleteLayer` for layers owning `styleApply`). Disjoint from `foliplus:layer:retired` per deletion path.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `foliplus:mode:changed`                    | notification | `{ component, mode }` — a component's active mode changed (measurement start/stop, export crop/export, LayerControl focus). `mode` is `null` when the component released the map.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `foliplus:export:started`                  | notification | `{ component }` — export process started (crop locked / download initiated).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `foliplus:export:finished`                 | terminal     | `{ component }` — export completed (success, failure or abort).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `foliplus:layer:content-changed`           | terminal     | `{ id }` — a layer's content changed (features, fields or geometry); layer-scope derived caches are invalidated by the single `notifyDataChanged` funnel.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `foliplus:layer:style-changed`             | terminal     | `{ id }` — a layer's style value changed through the **foliplus style write path**: one core commit funnel (style-panel dimension commits, the opacity projection, or `LayerApi.setStyle`). The `origin` metadata says whether the user's panel intent or a programmatic call initiated it. Pure component repaints (a canvas redraw or a label plan) do **not** fire it, and programmatic `layer.setStyle()` on the underlying Leaflet layer bypasses the path entirely. The event carries the id only; read the fresh value back with `LayerApi.getStyle(id)` (or the actual paint with `LayerApi.getPaint(id)`). |
| `foliplus:control:attached`                | notification | `{ component }` — a control finished attaching to the map (`onAdd` complete). Lets LayerControl run its init pass from a ready signal instead of a timer.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `foliplus:control:overlay-clear`           | notification | `(void)` — a floating overlay is being opened; every peer overlay (menu, attrs, style, rename, focus, and Leaflet's popups) tears itself down. Each peer decides for itself whether to close and how.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `foliplus:layer:filter-changed`            | notification | `{ id }` — a component's filter changed. It is a **notification in the public event set** (listed in `capabilities.events`), not a public intent event: the filter's owner has already applied and re-rendered when it publishes, and observers pull the fresh model with `LayerApi.getFilterModel(layerId, source)` (or the raw AST with `getFilterValue`). The public intent channel is `foliplus:layer:visibility-intent-changed`, which carries `{ isVisible }`.                                                                                                                                                |
| `foliplus:layer:view-changed`              | notification | `{ version, changes }` — the public layer view moved: `version` is the one version allocated at the resolve exit and `changes` are bounded category+key hints. Subscribers read the full view from `map.foliplus.layerApi.view()`; this is the one channel for panel row, role, order, capability and basemap projections.                                                                                                                                                                                                                                                                                          |

## Policy

Each event declares one publish policy, resolved once and stored with the
event's listeners — a dispatcher cannot choose a different contract at a call
site:

- **terminal** — the event is the operation's last step. Every listener runs;
  the first failure is raised to the producer once the fan-out is done.
- **notification** — the event sits _inside_ a producer's transaction. Every
  listener still runs, but a consumer failure is recorded to the diagnostic log
  instead of being thrown, so an observer cannot interrupt the producer's
  remaining local work.

Both policies run **every** listener; they differ only in what happens to a
throwing one. The `origin` metadata (`intent`/`programmatic`/`system`)
answers _who initiated_ an event when the producer declared one; a void event
carries the origin as its only argument.

## Examples

The two examples below use the same idea: a subscriber reacts to a change
without being the producer.

**React to a style change (JavaScript).** `foliplus:layer:style-changed` fires
after the style is committed; read the fresh value from the layer, not from
the payload.

```javascript
map.foliplus.events.on("foliplus:layer:style-changed", ({ id }) => {
  const layer = map.foliplus.layerApi.getLayer(id);
  if (!layer) return;
  // read the fresh style from the layer, not from the payload
  syncMyExternalLegend(layer);
});
```

**React to a visibility toggle (JavaScript).** `foliplus:layer:visibility-intent-changed`
fires when the user's _stored choice_ moved, even if policy kept the layer off
the map. Subscribers that mirror the user's intent (checkboxes, sliders,
controls) ride this channel, not `foliplus:layer:shown-changed`.

```javascript
map.foliplus.events.on("foliplus:layer:visibility-intent-changed", ({ id, intent }) => {
  if (!intent.isVisible) return;
  const layer = map.foliplus.layerApi.getLayer(id);
  if (layer) bringToFront(layer);
});
```

There is no Python-side `on` — the bus is JavaScript-only. If you are writing
a notebook and want to observe an event, add a small JS block to the map:

```python
import folium
from foliplus import LayerControl

m = folium.Map(location=[31.23, 121.47], zoom_start=10)
LayerControl().add_to(m)
# Observe a foliplus event from Python by injecting a JS listener:
map_var = m.get_name()
script = """
<script>
  window.addEventListener('load', function () {
    var bus = __MAP__.foliplus && __MAP__.foliplus.events;
    if (bus) bus.on('foliplus:layer:style-changed', function (payload) {
      console.log('style changed for layer', payload.id);
    });
  });
</script>
"""
m.get_root().html.add_child(folium.Element(script.replace("__MAP__", map_var)))
m
```

The Python variable `m` does not become a browser variable: folium renders
the map under a generated name (`map_<hash>`, the `m.get_name()` value), so
the script above substitutes that real name for `__MAP__` before injecting.
Do not reference `m` directly in the JavaScript — no such global exists in
the page. The listener is registered on the window `load` event rather than
called immediately because folium emits an `add_child` script before the
map variable itself; deferring until `load` guarantees both the map and
`map.foliplus.events` exist when the subscription runs. A placeholder
`replace` is used instead of an f-string so the JavaScript braces need no
escaping.

The map is built explicitly here because there is no data layer to hand to
`explore`. If your data is a GeoDataFrame, start from `gdf.explore(...)`
instead and inject the same script into the map it returns.

## Contract boundary

The **public event names are the stable API.** The events listed in
`map.foliplus.layerApi.capabilities.events` are a public contract: a consumer
may subscribe to them and rely on them firing with the documented payload
shape. The rest of the catalog is internal and may change without notice. The
**payload fields are implementation details** — they are typed and documented per release, but a
subscriber should not treat a field it has not seen as guaranteed, and should
never reconstruct a value it can read from `LayerApi` or the owning control.
Void events (`foliplus:control:overlay-clear`) carry no payload at all — their
handler receives only the origin metadata.
