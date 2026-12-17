# Layer API

First-party and third-party controls both reach layer state through
`map.foliplus.LayerAPI`. Third-party code reads that handle directly; first-party
controls bootstrap it with the accessor helpers described under Accessor helpers.
The lightweight stub and the full LayerController expose the same slots, so a
consumer never has to branch on which one is mounted; data-backed slots answer
empty/false on the stub (each row below documents its fallback).

## Version and capabilities

`api.capabilities.version` is the API contract version (currently `5`), independent of
the foliplus package version. `api.capabilities` is a frozen descriptor of API
_shape_ — not of how many layers are on the map. Feature-detect a new slot there
instead of sniffing the implementation or trying the slot and catching errors. Version 2 marks the removal of the legacy DOM-typed members. Version 3 adds the
export snapshot read and the filter-host registration slots (the `filter.hosts` bit
itself dates from v2, so gate host registration on the version or the slot). Version
4 is the removal of the `isLayerControl` diagnostic slot - the only breaking change
in it: there is no replacement to adopt, because the slot only reported whether the
mounted API was the full LayerControl. Ask the `capabilities` descriptor instead;
downstream code needs nothing further (the `layers` view is layer data, not a
mounted-control probe). foliplus's owner table is internal and is not part of the
public surface. Version 5 adds the `panelMounted` boolean: it answers "is the full
LayerControl panel mounted on this map" without probing other slots or catching
errors, and it is `false` while no LayerControl is mounted.

## When the API version bumps

- Adding an optional LayerAPI slot, a public type, or a capability field: bump `LAYER_API_VERSION` and add the slot to the surface table and the machine copy.
- Changing or removing an existing slot, its parameters, or its return shape: bump and mark the CHANGELOG entry **Breaking** (under the pre-v0.5.0 exception, implement directly without a deprecation window).
- Internal-only changes (no LayerAPI member and no published capability): no bump.
- Consumers gate on `capabilities.version >= N` or on the slot itself, never on a capability bit that predates the slot.

## Reason codes

Every public failure code is one member of the frozen `LAYER_REASON` table
(`core/layer/query/public.ts`); the `LayerReason` type is their union. Values
carry their family prefix. Branch on the value, never on a message.

| Family             | Codes                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `commandRejection` | `commandRejection.unknownType`, `commandRejection.invalidDoc`, `commandRejection.invalidPersist`, `commandRejection.reentrant`     |
| `visibility`       | `visibility.declared`, `visibility.container`, `visibility.zoom`, `visibility.opacity`, `visibility.filter`, `visibility.ancestor` |
| `dispatch`         | `dispatch.unsupportedCommand`, `dispatch.unknownId`, `dispatch.notAttached`                                                        |

## Public surface

<!-- layer-api-surface-start -->

| Slot                      | Kind      | Contract                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capabilities`            | read      | Frozen API-shape descriptor (`version`, `commands`, `events`, `dims`, `kinds`, `register`). Feature-detect here instead of inferring from mounted controls or map contents.                                                                                                                                                                                                                |
| `version`                 | `string`  | Human-readable structural version, the same constant `capabilities.version` derives from.                                                                                                                                                                                                                                                                                                  |
| `panelMounted`            | read      | True when the full LayerControl panel is mounted on this map, false while no LayerControl is mounted. Derived from the mounted implementation's owner table, not self-reported: use it instead of probing `layers` or other slots.                                                                                                                                                         |
| `visibilityOf`            | read      | Effective visibility verdict `{ visible, reason }`, or `null` for an unknown id. `reason` is a `LAYER_REASON.visibility` code: declared then container then zoom then opacity then filter then ancestor.                                                                                                                                                                                   |
| `getVisibility`           | read      | One merged visibility answer `{ visible, intentVisible, reason }`, or `null` for an unknown id or a detached panel. `visible`/`reason` are the effective six-factor verdict; `intentVisible` is the stored intent fact (user choice, else the author's default) and never re-derives `visible`.                                                                                            |
| `layers`                  | read      | Read-only live proxy over the registered layers on the full LayerController; the proxy blocks every mutation of the registry. The lightweight stub has no registry and returns a frozen empty array. Treat both as re-readable, not cacheable.                                                                                                                                             |
| `layerIds`                | read      | Every registered layer id in registry order, frozen (transient layers included: they are on the map without being in the View). One frozen array per registry revision: repeated reads return the same identity.                                                                                                                                                                           |
| `unregisterLayer`         | write     | Remove a layer from the registry without erasing its stored user state.                                                                                                                                                                                                                                                                                                                    |
| `getLayerPanes`           | read      | Pane names a registered layer's content lives in, including panes the surface synthesized; unknown id returns an empty list.                                                                                                                                                                                                                                                               |
| `deleteLayer`             | write     | Remove a layer and drop every persisted value the user set for it. The single destructive deletion path.                                                                                                                                                                                                                                                                                   |
| `forgetSavedOrder`        | write     | Drop one id's saved order slot so its next registration lands at the top instead of returning to the arranged position. Optional slot: older runtimes omit it; treat an absent slot as a no-op (`false`).                                                                                                                                                                                  |
| `dropPersistedLayerState` | write     | Drop all persisted user values for an id while leaving it registered; used by component clear paths. Optional slot: older runtimes omit it; treat an absent slot as a no-op (`false`).                                                                                                                                                                                                     |
| `dropPersisted`           | write     | One persisted-state drop with an explicit scope: `order` drops only the stored order slot, `all` drops every persisted user value without unregistering. `all` stays reachable from an explicit user action only. Returns true when something was dropped.                                                                                                                                 |
| `bringLayerToFront`       | write     | Move a registered overlay layer to the front of its role.                                                                                                                                                                                                                                                                                                                                  |
| `setVisible`              | write     | Set a layer's visibility through the same funnel as the panel checkbox; returns `false` for unknown ids.                                                                                                                                                                                                                                                                                   |
| `setLabel`                | write     | Write a label patch through the core label seam; returns `false` when no owned surface accepts it.                                                                                                                                                                                                                                                                                         |
| `setBorder`               | write     | The single public border write; a delegated layer receives the validated patch from its style hook. Optional slot: older runtimes omit it; treat an absent slot as `false`.                                                                                                                                                                                                                |
| `view`                    | read      | The ordered, read-only layer view derived from the same resolve facade as the panel rows. Both implementations provide it.                                                                                                                                                                                                                                                                 |
| `getLayer`                | read      | One layer's view row by id, or `null` when unregistered. Both implementations provide it.                                                                                                                                                                                                                                                                                                  |
| `dispatch`                | write     | Submit a command through the one apply funnel (`capabilities.commands` lists the accepted kinds: `visibility` and `uiIntent`); returns `{ ok: true }` or `{ ok: false, reason }` with a `LAYER_REASON.dispatch` code for unknown commands, ids or pre-attach calls. The `uiIntent` arm reveals a row without touching visibility or document state. Optional slot: older runtimes omit it. |
| `reveal`                  | UI intent | Unfold, scroll to and briefly highlight a layer's panel row. Never changes visibility or any layer document state; the unfolded panel state is persisted like a manual unfold. Returns `false` for an unknown id, a detached panel, or a row that cannot be shown.                                                                                                                         |
| `intentVisible`           | read      | The user's stored visibility choice, or the declared default when untouched. This is intent, not effective paint state. Optional slot: absent on runtimes without intent storage (`undefined`); fall back to `true`.                                                                                                                                                                       |
| `createCanvas`            | factory   | Create a canvas-owned layer from the shared canvas seam.                                                                                                                                                                                                                                                                                                                                   |
| `createLayers`            | factory   | Create the standard layer set owned by a component.                                                                                                                                                                                                                                                                                                                                        |
| `extractPoints`           | read      | Read a layer's point coordinates for geometric scans; a snapshot, not a live marker handle.                                                                                                                                                                                                                                                                                                |
| `forEachPoint`            | read      | Traverse point markers without allocating coordinate objects. Falls back to `extractPoints` on older runtimes. Optional slot: absent on older runtimes.                                                                                                                                                                                                                                    |
| `forEachFeature`          | read      | Plain-data twin of `forEachPoint`: one feature (geometry + numeric properties) per callback, never a Leaflet marker. Optional slot: absent on older runtimes.                                                                                                                                                                                                                              |
| `getFeatureCount`         | read      | Number of countable features: `null` for an unknown id, `undefined` when the layer has no countable provider. Optional slot: absent on older runtimes; show no count (never zero).                                                                                                                                                                                                         |
| `touchLayer`              | write     | Stamp a runtime mutation that did not re-register the layer. Optional slot: older runtimes omit it; treat an absent slot as a no-op (`false`).                                                                                                                                                                                                                                             |
| `moveLayerUp`             | write     | Move a layer one slot toward index 0 within its role; `false` at a boundary or for an unknown id. Optional slot: the lightweight stub omits it (`undefined`), so a consumer must treat an absent slot as `false`.                                                                                                                                                                          |
| `moveLayerDown`           | write     | Move a layer one slot away from index 0 within its role; `false` at a boundary or for an unknown id. Optional slot: the lightweight stub omits it (`undefined`), so a consumer must treat an absent slot as `false`.                                                                                                                                                                       |
| `moveLayer`               | write     | One move entry: `up`/`down` step one slot within the role, `front` moves to the head of the role. Respects the role boundary; `false` for an unknown id or when already at the requested edge. The direction tag is a compile-time discriminant (not persisted, not in events).                                                                                                            |
| `getStyle`                | read      | One layer's effective style snapshot with per-dimension provenance; the only public style read. Optional slot: absent on older runtimes; treat it as unavailable (the style snapshot is the only sanctioned source; never read the panel DOM).                                                                                                                                             |
| `dataChanged`             | write     | The single content-change funnel: invalidates the derived filter snapshot, replays the committed filter classes, moves the count revision and publishes one terminal item-content event. Persisting a filter condition does not enter this funnel.                                                                                                                                         |
| `exportSnapshot`          | read      | One layer's export-facing facts as a snapshot: carrier, canvas and pane names, or `null` for an unknown id. Optional slot: gate on `capabilities.version >= 3` or on the slot itself.                                                                                                                                                                                                      |
| `exportLayerIds`          | read      | Registered layer ids in registry order - the id source for an export walk. Deliberately not the View: a transient layer is on the map but not projected. Optional slot.                                                                                                                                                                                                                    |
| `getExportFacts`          | read      | One layer's export-facing facts as plain data (`id`, carrier `kind`, `panes`, optional `shadowPanes`/`canvasPane`/`tile`), or `null` for an unknown id. Never a Leaflet carrier, canvas element, DOM node or function: ExportControl resolves the DOM from `map` by pane name.                                                                                                             |
| `registerHost`            | write     | Register a component's filter host for one of its layers; returns an idempotent unregister, or `null` when no store answers. Optional slot: old runtimes lack it.                                                                                                                                                                                                                          |
| `setFilterDeclaration`    | write     | Write the author declaration of one (layer, source) filter slot. Optional slot.                                                                                                                                                                                                                                                                                                            |

<!-- layer-api-surface-end -->

The table above is the complete public surface: a new interface slot must be
added here in the same change, and a row without a slot is an error. Everything
else — `window.foliplus.core.*`, the tier barrels, panel DOM and the internal
command/doc types — is non-contract implementation detail and may disappear
without a version bump.

## Events

`map.foliplus.events` is the per-map semantic event bus: `on(name, handler)`
returns an unsubscribe function. First-party code can coalesce deliveries into
one animation frame with `subscribe(map, selector, handler, opts)` from
`core/event`; it is a view over the same bus, not a second subscription
mechanism. Handlers receive `(payload, meta)`: `meta.origin` says who initiated
the change and `meta.revision` is the bus delivery stamp.

The event catalog is documented once, in `doc/source/guide/event-bus.md`: its
names are machine-checked against `EVENTS` (`core/event/const.ts`) and its
payloads are declared in `EventPayloadMap` (`core/event/type.ts`). This section
does not repeat the catalog. `api.capabilities.events` lists the seven events
that are the public API; every other event on the bus is internal.

There is no single emission phase: each event is published by the module that
owns the fact, at the point that fact settles. For example,
`foliplus:control:attached` comes from `BaseControl` after `onAdd` completes,
`foliplus:layer:style-change` from the style write path,
`foliplus:layer:filter-change` from the filter's owner after it re-renders,
`foliplus:layer:item-content-change` from the count half of the data-change
funnel, and `foliplus:layer:view-changed` from the controller's single view
seam. The event bus guide documents when each event fires.

Rules:

- A payload carries only _what changed_ (ids and dimensions), never the new
  value's details; re-read state through the API.
- Public event names only grow: adding one is a minor change; removing one or
  changing its meaning needs a major version. Internal events may change or
  disappear without a version bump.

<!-- layer-api-deferred-start -->

### Deferred v1 slots

These slots are part of the v1 contract but are not implemented yet. They are
declared in the machine copy of the contract and tracked by the card named
there; feature-detect with `capabilities` / `version`, never by calling the
slot and catching the error.

| Slot                | Status   | What it will do                                     | Tracking |
| ------------------- | -------- | --------------------------------------------------- | -------- |
| `registerLayerType` | deferred | declare a custom layer type descriptor              | #1776    |
| `registerRowAction` | deferred | add a row menu action for third-party plugins       | #1776    |
| `setExtension`      | deferred | persist one plugin's private state in the layer doc | #1776    |
| `clearExtension`    | deferred | drop one plugin's private state                     | #1776    |

<!-- layer-api-deferred-end -->

## Accessor helpers

`map.foliplus.LayerAPI` is the public handle. Two module functions wrap it for
first-party bootstrap and are deliberately outside the tables above (they are not
`LayerAPI` slots):

- `requireLayerAPI(componentName, T, map)` asserts a **real** LayerControl is
  mounted (not the lightweight stub), shows the persistent hint and throws
  otherwise; controls that cannot work without the panel use it.
- `ensureLayerAPI(map, force = false)` returns the mounted API, or mounts the lightweight stub
  when no control has (the controller's destroy path downgrades through it with
  `force`; an existing stub is kept, so the call stays idempotent).

Both stay first-party internal: they are imported from the `#core/layer` barrel
under the G3 admission list rather than re-exported as public API. A third party
reads `map.foliplus.LayerAPI` and does not need them.

## Filter sub-contract

`map.foliplus.filterStore` is the per-map filter store shared by every
filter-capable control (Heatmap, Measure, LayerControl). A surface registers a
host for one `(layerId, source)` pair; reads, writes and resets all go through
the store, and the store is the only writer of `LayerDoc.layers[id].filter[source]`. Obtain it
with `ensureFilterStore(map)` (the same ensure-style accessor as the event bus
and the mode manager).

<!-- layer-filter-surface-start -->

| Symbol                  | Kind       | Contract                                                                                                                                                                                                                                             |
| ----------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ensureFilterStore`     | accessor   | Return the per-map store, creating and mounting it on first use; every control on a map shares the instance.                                                                                                                                         |
| `FilterStore`           | type       | The store facade: host registry, read/write/reset, filter model and revalidation.                                                                                                                                                                    |
| `FilterSourceHost`      | type       | The variant bits one surface supplies: normalize, apply, optional publish, dimensions, counts and hasFields.                                                                                                                                         |
| `FilterRecord`          | type       | The runtime filter record the store hands around: layer id -> namespace -> `{ touched, value }`. Its persisted home is `LayerDoc.layers[id].filter[source]`, stored per namespace as `{ value, owned }` (`FilterSlot`), never as this runtime shape. |
| `LayerFilter`           | type       | The filter AST (and/or/atom/enum) or `undefined` for no filter.                                                                                                                                                                                      |
| `LayerFilterModel`      | type       | What a filter panel renders for one source: dimensions, committed filter, kept and total counts.                                                                                                                                                     |
| `FilterEnumDimension`   | type       | One enum dimension a host exposes: field, options, truncation and multi-select flags.                                                                                                                                                                |
| `FILTER_KIND`           | vocabulary | The three leaf/dimension kinds persisted in filters (`enum` / `range` / `atom`).                                                                                                                                                                     |
| `FILTER_SOURCE`         | vocabulary | The two built-in source slots (`measure` / `generic`); dynamic sources are namespaced by the store.                                                                                                                                                  |
| `isBuiltinFilterSource` | helper     | True when a source name is one of the built-in slots; dynamic sources must not reuse those names (the heatmap registration refuses them).                                                                                                            |
| `parsePersistedFilter`  | helper     | Read one persisted filter node; an invalid node reads as no filter, never a partially-applied condition.                                                                                                                                             |
| `filterStep`            | helper     | Slider step derived from the data precision of a range's bounds (decimals capped at 6; a degenerate range gets 1).                                                                                                                                   |
| `dropStaleFilter`       | helper     | Keep a filter only while its field (or a field-less tree) matches the effective field; otherwise drop it as stale.                                                                                                                                   |
| `matchesValues`         | helper     | The one predicate over a field record and a filter AST: empty filter matches, and/or recurse, enum and numeric atoms stay strict.                                                                                                                    |

<!-- layer-filter-surface-end -->

These names are exported from the `#core/layer` barrel for first-party
controls (the tier-barrel rule). A third party obtains the store from
`map.foliplus.filterStore` (its type is `FilterStoreReader`: a read-only face; host
registration goes through `LayerAPI.registerHost`); the `window.foliplus.core.*`
namespace is not a contract and may disappear with a build. The store's engine internals
(`buildFilterFeatures`, `filterLeafSet`, `normalizeFilter`, `pickFilterField`, ...)
are not part of this sub-contract: a first-party control that still needs one is
admitted explicitly in `test/js/guard/layer-public-surface.allowlist.json` with a
reason and a tracking card.

## Reading and writing

Read effective state from `view()`, `getLayer(id)`, `visibilityOf(id)` and
`getStyle(id)`; read user intent from `intentVisible(id)`. Never reconstruct
state from panel DOM, row order or class names.

`getStyle(id)` returns the resolved declared / intent values, not a read-back
of the map paint. An external `layer.setStyle()` / `setIcon()` / `setOpacity()`
is unobservable - Leaflet emits no style-change event - so the physical value
may be stale; the map paint is authoritative for what is actually drawn.

Writes go through the named
methods above; they are the only supported way to change layer state, and they
share the panel's funnel so the persisted document, map and panel stay in sync.

## Adding a consumer

A first-party control that reads or writes layer state is a consumer. Follow the
same order the panel does; each step points at the section that owns its detail
instead of repeating it.

1. **Entry.** Use `requireLayerAPI(name, T, map)` when the control cannot work
   without a real LayerControl panel, and `ensureLayerAPI(map)` when the
   lightweight stub is enough (see Accessor helpers).
2. **Read.** Read effective state from `view()`, `getLayer(id)`,
   `visibilityOf(id)` and `getStyle(id)`; read the user's choice from
   `intentVisible(id)` (see Reading and writing). Never rebuild state from the
   panel DOM, row order or class names.
3. **Write.** Use the named LayerAPI methods. `dispatch(command)` is the
   visibility command only today (`capabilities.commands`); it answers
   `{ ok: true }` or `{ ok: false, reason }`, so branch on `reason`
   (`LAYER_REASON.dispatch`, see Reason codes) instead of treating `false` as
   "unknown id". Never write the order document, the registry or a runtime
   store directly.
4. **Events.** Subscribe with `map.foliplus.events.on(name, handler)`; the
   public set is `api.capabilities.events` and the catalog lives in the event
   bus guide (see Events). First-party code may coalesce deliveries with
   `subscribe(map, selector, handler, opts)` from `core/event`. Do not hold a
   manager reference to link two controls.
5. **Register.** Create your own layers with `createLayers(...)` or
   `createCanvas(...)`, and feature-detect every optional slot through
   `api.capabilities` - a `false` bit is honest until its implementation lands
   (see Deferred v1 slots). Register a filter host only through `registerHost`
   when the control owns filter state (see Filter sub-contract).
6. **Imports.** Import from `#core/layer` only through its barrel. An internal
   name needs an entry in
   `test/js/guard/layer-public-surface.allowlist.json` with a reason and a
   tracking card; a deep path import is rejected by `import-boundary`. Do not
   hold a reference to the layer registry or to the order document.

A control that only needs the public face adds no allowlist entry. The allowlist
is a burn-down list, not a second whitelist: an entry whose import disappears
fails the guard as stale.
