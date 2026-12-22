# Layer style change event

{currentmodule} foliplus

This page documents the `foliplus:layer:style-changed` event: when it
fires, what its payload carries, what a subscriber should do with it, and
how it differs from the neighbouring `foliplus:layer:shown-changed` event.

The event catalog lives in {doc}`event-bus`; the entry points are listed in
{doc}`public-api`.

## Quick reference

| Field      | Value                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Event name | `foliplus:layer:style-changed`                                                                                                  |
| Payload    | `{ id: string }` -- the foliplus layer id                                                                                       |
| Policy     | Terminal (published as the last step of a style operation; a throwing handler cannot corrupt the style state already committed) |
| Fires on   | A style change through the **foliplus style write path** only                                                                   |

## When it fires

`foliplus:layer:style-changed` is published **only** when a committed style
change goes through the foliplus style write path. Every producer reaches the
bus through one core funnel, so the list is by entry point, not by component:

- `LayerControl` -- a style-panel commit of any dimension: fill, border,
  size, icon, icon-color, marker-color, label or opacity. Vector dimension
  writes are coalesced by `styleBag`, which announces once per committed
  frame batch.
- The opacity projection -- an opacity write that moved the stored intent.
- `LayerAPI.setStyle` -- the one public write entry, owned or delegated
  through its `label` / `border` patch domains. A delegated component (`HeatmapControl`,
  `MeasureControl`) updates its own value and repaints, then the funnel
  announces once; the component never publishes the event itself.

The event carries an `origin` in its metadata: `{ kind: "intent", via:
"panel" }` for a user's panel interaction and `{ kind: "programmatic", via:
"self" }` for a host call through `LayerAPI`. Consumers that need to tell a
user edit from an API write read the metadata, not the payload.

A component's own repaint -- a canvas redraw, a label re-plan, a toggle that
only rewrites chips -- is **not** a style commit and publishes nothing. The
style event means "the committed style state moved", never "some pixels were
painted".

Programmatic `layer.setStyle()` calls on the underlying Leaflet layer
**bypass** the foliplus write path and therefore do **not** fire this
event. The same is true of any direct manipulation of the layer's options
object. If your code sets a style by reaching past foliplus, subscribers
will not be notified -- route the change through a style panel or
`styleBag.apply` when you want the event to publish.

The event is published **after** the style is committed. The panel has
already re-rendered, the stored style record is already written, and the
map already reflects the new style when a handler runs. A subscriber
therefore reads a consistent world; it does not need to wait for a
follow-up event.

## Payload

```typescript
interface LayerStyleChangePayload {
  id: string; // the foliplus layer id
}
```

The payload is deliberately an **id-only carrier**. It names _which_ layer
changed, not _what_ the new style is. This is intentional and symmetric
with `foliplus:layer:filter-changed`:

- The style's owner (the component that declared `styleApply`) has
  already applied and rendered the change by the time the event publishes.
- A subscriber that needs the _value_ of the change pulls it from the owner
  through the same channel the owner reads -- `map.foliplus.LayerAPI`, or
  the component's own style accessor. It never reconstructs the value from
  the payload.
- Carrying only the id keeps the event cheap to publish on every settled
  input of a color picker or slider, where a full before/after snapshot
  would be wasteful.

Example:

```javascript
map.foliplus.events.on("foliplus:layer:style-changed", ({ id }) => {
  const layer = map.foliplus.LayerAPI.getLayer(id);
  if (!layer) return;
  // read the fresh style from the layer, not from the payload
  syncMyExternalLegend(layer);
});
```

## What a subscriber should do

{rubric} Do

- **Read the layer's current style** through `LayerAPI` or the owning
  component when you need the value. The payload gives you the _which_,
  not the _what_.
- **Debounce fan-out work.** A color-picker drag publishes on settled
  input, so a subscriber that re-renders a large legend should throttle on
  its side.
- **Treat the event as a notification, not a command.** The style is
  already applied; re-applying it from a handler is redundant and can
  fight the panel.

{rubric} Do not

- **Do not expect it from raw Leaflet writes.** `layer.setStyle()` and
  direct `options` mutation bypass the foliplus write path and publish
  nothing.
- **Do not use it to detect membership changes.** A style change does not
  add or remove a layer -- that is `foliplus:layer:membership-changed`
  (a reorder publishes only the `foliplus:layer:view-changed` order hint).
- **Do not assume a specific dimension changed.** The payload does not say
  _which_ style dimension moved (fill, border, opacity, ...). If you only
  care about one dimension, re-read it from the layer and compare against
  your last-known value.

## vs `foliplus:layer:shown-changed`

The two events are easy to confuse because both carry a small payload and
both are terminal. They answer different questions:

|                     | `foliplus:layer:shown-changed`                                                                 | `foliplus:layer:style-changed`                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Question it answers | _Is this layer's shown face on the map, and what is it?_                                       | _Did this layer's committed style change?_                            |
| Payload             | `{ id, kind }`                                                                                 | `{ id }`                                                              |
| Fires when          | Registry/membership changes: registered, unregistered, toggled on/off, re-attached.            | A style dimension moves through the foliplus write path.              |
| Semantic scope      | **Effective** map membership after policy (focus, zoom range) is applied.                      | The **committed style** of a layer that is already a member.          |
| Does NOT fire on    | A pure style change (paint moved, membership did not).                                         | A membership change (layer added/removed/reordered, paint unchanged). |

A concrete walk-through: unchecking a layer's visibility checkbox fires
`foliplus:layer:shown-changed` (shown face flipped) but not
`foliplus:layer:style-changed` (paint unchanged). Recoloring that same
layer fires `foliplus:layer:style-changed` but not
`foliplus:layer:shown-changed` (shown face unchanged). A single user action
that does both -- rare -- fires both.

There is also `foliplus:layer:visibility-intent-changed`, which carries the user's
_visibility intent_ (`{ id, kind, intent: { visible } }`) separately
from the effective shown face. It exists because policy (zoom range, focus)
can gate the effective flip: a user who checks a box while the layer sits
outside its zoom range fires `visibility-intent-changed` without a
`shown-changed`. Style is a different dimension again and rides
`style-changed`, not `visibility-intent-changed`.

## Notes

- The event is synchronous -- subscribers run in the same tick as the
  publish.
- The bus is per-map. Two maps on one page have independent buses, so an
  id is only meaningful within the map that published the event.
- A style change on a layer that is not (or no longer) registered still
  publishes with its id; guard `LayerAPI.getLayer(id)` returning null.
