# Layer API

This page documents `map.foliplus.layerApi`; see {doc}`public-api` for the
complete entry-point set.

First-party and third-party controls both reach layer state through
`map.foliplus.layerApi`. Third-party code reads that handle directly; first-party
controls bootstrap it with the accessor helpers described under Accessor helpers.
The lightweight stub and the full LayerController expose the same slots, so a
consumer never has to branch on which one is mounted; data-backed slots answer
empty/false/null on the stub, and there is no optional fallback to branch on.

## Version and capabilities

`api.capabilities.version` is the API contract version (currently `10`), independent of
the foliplus package version. It is the numeric literal type `10`
(`LAYER_API_VERSION = 10 as const`); the persisted `RECORD_VERSION` is numeric as
well, while semver, build and schema fingerprints stay strings - do not compare
across those domains. `api.capabilities` is a frozen descriptor of API
_shape_ — not of how many layers are on the map. Feature-detect a new slot there
instead of sniffing the implementation or trying the slot and catching errors.

Version 2 marks the removal of the legacy DOM-typed members. Version 3 added the
export snapshot read and the filter-host registration slots. Version 4 removed the
`isLayerControl` diagnostic slot — ask the `capabilities` descriptor instead.
Version 5 added `panelMounted` (renamed `LayerControlMounted` in v6, then `isLayerControlMounted` in v10). **Version 6 is the clean contract**: every slot is
required (there is no old-runtime optional fallback), the top-level `version` string
is gone (read `capabilities.version`), and the read face is pure data.
`layers`/`extractPoints`/`forEachPoint` are removed (`layerIds` and `forEachFeature`
replace them), `exportLayerIds` is now `layerIds`, `visibilityOf` + `intentVisible`
are merged into `getVisibility` (name unchanged by v10), `exportSnapshot` is `getExportFacts`,
`getFeatureCount` answers `number | null`, `setVisible`/`reveal` go through
`dispatch`, the three move slots are `moveLayer(id, to)`, and the two drop slots are
`dropPersisted(id, scope)` (renamed `clearPersisted` in v10). `capabilities` keeps `version`, `commands`, `events`,
`dimensions`, `kinds`, `register` and `filter` (`{ hostContract: 1 }`).

`LAYER_COMMAND` is the named public vocabulary for every command kind: `LAYER_COMMAND.VISIBILITY`, `UI_INTENT`, `FILTER`, `FILTER_RESET`, `FILTER_DROP` and `FILTER_REVALIDATE`. It is exported beside `LAYER_REASON`, `capabilities.commands` is derived from the same members, and `LayerCommand["kind"]` is the literal union of their values. Dispatch with the members (`{ kind: LAYER_COMMAND.FILTER_RESET, id }`) instead of spelling the strings, so a third-party control reads exactly the vocabulary the core validates.

**Version 7 is the clean filter contract**, a breaking change under the pre-v0.5.0
policy. The public `map.foliplus.filterStore` object, the `FilterStoreReader` type
and the `ensureFilterStore` / `FilterStore` barrel exports are removed: plugins —
first-party and third-party alike — reach filters only through the LayerApi filter
slots (`registerFilterHost`, `setFilterDeclaration`, `getFilterValue`,
`getFilterSlot`, `getFilterModel` and the `filter*` dispatch commands). `registerHost` is renamed
`registerFilterHost` (no alias) and takes the `contractVersion` it targets.
`getFilterValue`, `getFilterSlot` and `getFilterModel` return deeply frozen pure data:
the `onField` write callback is gone, and a panel switches fields through a
`filterReset` command. `canFilter(layerId)` (added in v10) is the panel's
filter-entry gate exposed as a read, so a consumer never re-implements the
menu's capability-plus-presence judgement. `map.foliplus.events` is a read-only subscription façade
(subscriptions and diagnostics only; emit/publish stay internal). `modes` and
`interaction` are **not mounted on `map.foliplus` and not declared on
`MapFoliplus`**: core owns them in per-map WeakMaps; first-party controls import
`ensureModes`/`ensureInteraction`/`peekMode` from their core modules directly, and
third parties have no map-level write handle to them. `hint` is a documented,
validated action API.

**Version 8 is the clean style contract**, a breaking change: the public style
surface is one read/write pair, `getStyle(id)` and `setStyle(id, patch)`;
`setLabel` and `setBorder` are removed. `LayerStylePatch` groups writes by
domain (`label`, `border`), validates every named domain before writing any,
and commits once.

**Version 9 added `getPaint(id)`**, the actual-paint read: the colors a layer is
drawing through its live Leaflet options, as opposed to `getStyle(id)`'s resolved
declared / intent values. The return type `LayerPaint` joins the public type
exports; the slot is additive (an API-shape addition, not a breaking change).

**Version 10 added `canFilter(layerId)`**, the panel's filter-entry gate as a
public read. It answers the same question the ⋮ menu asks before it renders its
Filter row — the row declares the filter capability (`filterProvider` +
`filterSetter`, never inferred from style delegation) and it has something to
filter (a committed value, a bounded O(K) field-window probe, or a
component-owned model) — so a consumer can tell a filterable row from one whose
panel would open empty without opening it. The slot is additive (not a breaking
change).

**Version 10 also renames four slots**, a breaking change under the pre-v0.5.0
policy. `isFilterable` never shipped, so the filter-entry gate is written
`canFilter` from the start. `touchLayer` becomes `markLayerUpdated`: it only
stamps the layer's `updatedAt`, publishing no event and moving no revision,
whereas the funnel that does both is `notifyDataChanged` (formerly
`dataChanged`). `dropPersisted` becomes `clearPersisted`, and the boolean
`LayerControlMounted` becomes `isLayerControlMounted`, matching the `isXxx`
property-getter spelling of the other state reads. `getVisibility` keeps its
name: like `getLayer`/`getStyle`/`getPaint` it is a plain `getXxx` read, so it
carries no return-type suffix. `setFilterDeclaration` keeps its name but names
its third parameter `filter`. In the public row shape, `LayerViewRow.kind`
keeps its name and is now typed as the shared `OrderKind` vocabulary derived
from `ORDER_KIND`, so the row shape gains no second spelling of the kind.

The per-map handle is spelled `map.foliplus.layerApi` (formerly `map.foliplus.LayerAPI`), and the contract type it returns is `LayerApi` (formerly `LayerAPI`); the type name is renamed alongside the mount key.

## When the API version bumps

- Adding a LayerApi slot, a public type, or a capability field: bump `LAYER_API_VERSION` and add the slot to the surface table and the machine copy.
- Changing or removing an existing slot, its parameters, or its return shape: bump and mark the CHANGELOG entry **Breaking** (under the pre-v0.5.0 exception, implement directly without a deprecation window).
- Internal-only changes (no LayerApi member and no published capability): no bump.
- Consumers gate on `capabilities.version >= N` or on the slot itself, never on a capability bit that predates the slot.
- The contract has no optional slots: a slot is either implemented by both the controller and the stub, or it is not part of the contract.

## Reason codes

Every public failure code is one member of the frozen `LAYER_REASON` table
(`core/layer/query/public.ts`); the `LayerReason` type is their union. Values
carry their family prefix. Branch on the value, never on a message.

| Family             | Codes                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `commandRejection` | `commandRejection.unknownType`, `commandRejection.invalidDoc`, `commandRejection.invalidPersist`, `commandRejection.reentrant`         |
| `visibility`       | `visibility.declared`, `visibility.container`, `visibility.zoom`, `visibility.opacity`, `visibility.filter`                            |
| `dispatch`         | `dispatch.unsupportedCommand`, `dispatch.unknownId`, `dispatch.notAttached`                                                            |
| `filter`           | `filter.unknownLayer`, `filter.unknownSource`, `filter.notHostOwner`, `filter.invalidValue`, `filter.hostError`, `filter.hostConflict` |

## Public surface

<!-- layer-api-surface-start -->

| Slot                    | Kind    | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capabilities`          | read    | Frozen API-shape descriptor (`version`, `commands`, `events`, `dimensions`, `kinds`, `register`, `filter` with hostContract = 1). Feature-detect here instead of inferring from mounted controls or map contents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `isLayerControlMounted` | read    | True when the full LayerControl panel is mounted on this map, false while no LayerControl is mounted. Derived from the mounted implementation's owner table, not self-reported.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `getVisibility`         | read    | One merged visibility answer `{ isVisible, intentVisible, reason }`, or `null` for an unknown id or a detached panel. `isVisible`/`reason` are the effective six-factor verdict; `intentVisible` is the stored intent fact (user choice, else the author's default) and never re-derives `isVisible`.                                                                                                                                                                                                                                                                                                                                                                                      |
| `layerIds`              | read    | Every registered layer id in registry order, frozen (transient layers included: they are on the map without being in the View). One frozen array per registry revision: repeated reads return the same identity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `unregisterLayer`       | write   | Remove a layer from the registry without erasing its stored user state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `deleteLayer`           | write   | Remove a layer and drop every persisted value the user set for it. The single destructive deletion path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `clearPersisted`        | write   | Drop persisted state for one id with an explicit scope: `order` drops only the stored order slot, `all` drops every persisted user value without unregistering (style intents and provenance, visibility/opacity/zoom, the layer's label config, and every filter slot including declarations). `all` is reachable from an explicit user action only. Returns true when something was dropped.                                                                                                                                                                                                                                                                                             |
| `setStyle`              | write   | The single public style write: one `LayerStylePatch` grouped by style domain (`label`, `border`), committed once. Validates every named domain before writing any; returns false and writes nothing for an empty patch, an unknown domain, a domain with no valid field, an unregistered id, a detached panel or a missing capability. When at least one domain changed it writes them, returns true and publishes exactly one `LAYER_STYLE_CHANGED` (origin `PROGRAMMATIC/SELF`; the panel's own rows use `INTENT/PANEL`). An all-no-op patch returns false with no event; an owner throw propagates with no event (no cross-domain rollback is promised). Read back with `getStyle(id)`. |
| `view`                  | read    | The ordered, read-only layer view derived from the same resolve facade as the panel rows. Both implementations provide it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `getLayer`              | read    | One layer's view row by id, or `null` when unregistered. Both implementations provide it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `dispatch`              | write   | Submit a command through the one apply funnel (`capabilities.commands` lists `visibility`, `uiIntent`, `filter`, `filterReset`, `filterDrop`, `filterRevalidate`, all named by `LAYER_COMMAND`); returns `{ ok: true, changed? }` or `{ ok: false, reason }`. `visibility`/`uiIntent` reject with `LAYER_REASON.dispatch.*`; filter commands reject with `LAYER_REASON.filter.*` (`unknownLayer`, `unknownSource`, `notHostOwner`, `invalidValue`, `hostError`). `changed` is reported for filter writes and revalidation. The `uiIntent` arm reveals a row without touching visibility or document state.                                                                                 |
| `createCanvas`          | factory | Create a canvas-owned layer from the shared canvas seam. The returned `CanvasHandle` extends `SurfaceHandle` (`register`, `unregister`, `isRegistered`, `bringToFront`, `dispose`) and carries its DOM carrier as `canvas`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `createLayers`          | factory | Create the standard layer set owned by a component. The returned `LayersHandle` extends `SurfaceHandle` (`register`, `unregister`, `isRegistered`, `bringToFront`, `dispose`); `dispose` drops the set and unregisters it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `forEachFeature`        | read    | The one generic feature read: one `LayerFeatureData` (plain-number geometry + normalized numeric properties) per callback, never a Leaflet marker or DOM node.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `getLayerPanes`         | read    | Pane names a registered layer's content lives in, including panes the surface synthesized; unknown id returns an empty list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `getExportFacts`        | read    | One layer's export-facing facts as plain data (`id`, carrier `kind`, `panes`, optional `shadowPanes`/`canvasPane`/`tile`), or `null` for an unknown id. Never a Leaflet carrier, canvas element, DOM node or function: ExportControl resolves the DOM from `map` by pane name.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `registerFilterHost`    | write   | Register one component filter host for `(layerId, source)`. `source` is one layer-level channel: a second, different host for the same slot is refused with `filter.hostConflict` (the first host and its stored value stay); unregister the current host first to replace it. The registration carries `contractVersion: 1` (the `capabilities.filter.hostContract` value); an unsupported version or malformed registration is ignored with a no-op disposer. The returned disposer is idempotent and removes only its own registration. Every host callback is error-isolated by core (`filter.hostError`, reported through `map.foliplus.onError` when the host installed it).         |
| `setFilterDeclaration`  | write   | Write the author declaration of one `(layerId, source)` filter slot; `undefined` clears it. Declarations are in-memory only and never persisted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `getFilterValue`        | read    | The current effective filter for one slot (`undefined` = none), returning the stored **deep-frozen** AST reference (the complete tree, including nested `children`/`values`/`range` arrays). Never copies a tree on read and never exposes a store handle or `onField` callback.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `getFilterSlot`         | read    | One **deep-frozen** pure-data snapshot `LayerFilterSlot` (`layerId`, `source`, `declared`, `intentOwned`, `value`; the AST members are frozen deeply), or `null` when the slot has no host, declaration or owned intent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `getFilterModel`        | read    | One **deep-frozen** `LayerFilterModel` (dimensions, committed filter, kept/total counts, optional fields) for the slot's registered host, or `null` when no host answers. Dimensions/fields are detached frozen copies of the host's data; no callbacks.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `canFilter`             | read    | Whether the panel offers a filter entry for this layer — the same gate the menu's Filter row asks: the row declares the capability (`filterProvider` + `filterSetter`, never inferred from style delegation) and it has something to filter (a committed value, an O(K) bounded field-window probe that never builds the full model, or a component-owned model). Pure boolean read, no side effect. The lightweight stub owns no registry row and answers from the filter runtime's registered state (a committed generic value or a host answering a model).                                                                                                                             |
| `getFeatureCount`       | read    | Number of countable features, or `null` when the id is unknown or the layer has no countable provider; `getLayer(id)` distinguishes the two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `markLayerUpdated`      | write   | Stamp a runtime mutation that did not re-register the layer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `moveLayer`             | write   | One move entry: `up`/`down` step one slot within the role, `front` moves to the head of the role. Respects the role boundary; false for an unknown id or when already at the requested edge. The direction tag is a compile-time discriminant (not persisted, not in events).                                                                                                                                                                                                                                                                                                                                                                                                              |
| `getStyle`              | read    | One layer's effective style snapshot with per-dimension provenance; the only public style read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `getPaint`              | read    | The paint a registered layer actually draws, read from the live Leaflet options of every leaf: `LayerPaint` (`kind` face or `mixed`/`none`, primary `color`, `border`, paired `opacity`, `multicolor`, sorted `colors`). `null` for an unknown id; a registered carrier that paints no color answers the empty paint. The actual-paint counterpart of `getStyle`, which reports resolved declared/intent instead.                                                                                                                                                                                                                                                                          |
| `notifyDataChanged`     | write   | The single content-change funnel: invalidates the derived filter snapshot, replays the committed filter classes, moves the count revision and publishes one terminal item-content event.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

<!-- layer-api-surface-end -->

The table above is the complete public surface: a new interface slot must be
added here in the same change, and a row without a slot is an error. Everything
else — `window.foliplus.core.*`, the tier barrels, panel DOM and the internal
command/doc types — is non-contract implementation detail and may disappear
without a version bump. One name is deliberately excluded: `registerLayer`
is not a `LayerApi` slot but the `LayerFactory` dependency hook
(`registerLayer: (opts: RegisterLayerOptions) => HTMLElement | null` in
`core/layer/runtime/layerFactory.ts`, injected by `ensureLayerApi` and by
`LayerController`); third parties register layers through `createLayers` /
`createCanvas`, which call that hook internally.

## Events

`map.foliplus.events` is the per-map **read-only subscription façade**:
`on(name, handler)` returns an unsubscribe function, `off(name, handler)`
removes one handler, and `hasListeners(name)` / `revision` / `eventCount` /
`listenerCount` are diagnostics. `emit`, `publish` and the rest of the internal
bus are not on the public face. A component-owned or custom producer claims a
namespace with `map.foliplus.registerOwner(...)` and emits through the returned
typed capability (see {doc}`event-bus`); plugins broadcast content changes
through `notifyDataChanged(id)` rather than emitting. First-party code can coalesce
deliveries into one animation frame with
`subscribe(map, selector, handler, opts)` from `core/event`; it is a view over
the same bus, not a second subscription mechanism. Handlers receive
`(payload, meta)`: `meta.origin` says who initiated
the change and `meta.revision` is the bus delivery stamp.

The event catalog is documented once, in `doc/source/guide/event-bus.md`: its
names are machine-checked against `EVENTS` (`core/event/const.ts`) and its
payloads are declared in `EventPayloadMap` (`core/event/type.ts`). This section
does not repeat the catalog. `api.capabilities.events` lists the events
that are the public API; every other event on the bus is internal.

There is no single emission phase: each event is published by the module that
owns the fact, at the point that fact settles. For example,
`foliplus:control:attached` comes from `BaseControl` after `onAdd` completes,
`foliplus:layer:style-changed` from the style write path,
`foliplus:layer:filter-changed` from the filter's owner after it re-renders,
`foliplus:layer:content-changed` from the count half of the data-change
funnel, and `foliplus:layer:view-changed` from the controller's single view
seam. The event bus guide documents when each event fires.

Rules:

- A payload carries only _what changed_ (ids and dimensions), never the new
  value's details; re-read state through the API.
- Public event names only grow: adding one is a minor change; removing one or
  changing its meaning needs a major version. Internal events may change or
  disappear without a version bump.

## Hint actions

`map.foliplus.hint` is a documented PUBLIC_ACTION API callable by any plugin
through the public face only; there is no separate first-party write channel.
Inputs are validated before they reach the hint manager, and invalid input is
logged and ignored rather than thrown into a caller's render pass:

- `set(key, slot, text, opts?)` — `key` must be a non-empty string, `slot` and
  `text` strings; `opts.duration` (when present) a finite non-negative number;
  `opts.icon` a string or `null`. Identical text + icon is a no-op.
- `clear(key, slot?)` — `key` non-empty string; `slot` optional string; omitting
  `slot` clears every slot of the key.
- `registerIcon(key, iconSvg)` — both strings; the SVG is sanitised through the
  shared allowlist parser before it can reach any hint element, and the icon
  propagates to every live map.

After a map unloads, the mounted actions are inert replacements (post-unload
`set` logs a warning; `clear`/`registerIcon` are harmless no-ops).

<!-- layer-api-deferred-start -->

### Deferred v1 slots

These slots are part of the v1 contract but are not implemented yet. They are
declared in the machine copy of the contract and tracked by the card named
there. `registerLayerType` and `registerRowAction` are probed through
`capabilities.register.layerType` / `.rowAction`; `setExtension` and
`clearExtension` have no register bit yet, so treat them as unavailable until
implemented. Never probe by calling the slot and catching the error.

| Slot                | Status   | What it will do                                     | Tracking |
| ------------------- | -------- | --------------------------------------------------- | -------- |
| `registerLayerType` | deferred | declare a custom layer type descriptor              | #2368    |
| `registerRowAction` | deferred | add a row menu action for third-party plugins       | #2368    |
| `setExtension`      | deferred | persist one plugin's private state in the layer doc | #2368    |
| `clearExtension`    | deferred | drop one plugin's private state                     | #2368    |

<!-- layer-api-deferred-end -->

## Accessor helpers

`map.foliplus.layerApi` is the public handle. Two module functions wrap it for
first-party bootstrap and are deliberately outside the tables above (they are not
`LayerApi` slots):

- `requireLayerApi(componentName, translate, map)` asserts a **real** LayerControl is
  mounted (not the lightweight stub), shows the persistent hint and throws
  otherwise; controls that cannot work without the panel use it.
- `ensureLayerApi(map, force = false)` returns the mounted API, or mounts the lightweight stub
  when no control has (the controller's destroy path downgrades through it with
  `force`; an existing stub is kept, so the call stays idempotent). The
  lightweight stub owns a real per-map filter runtime (in-memory adapter), so
  `registerFilterHost`, `setFilterDeclaration`, `getFilterValue*` and the `filter*`
  commands work with no LayerControl mounted; when LayerController mounts it
  binds its LayerDoc adapter to the same runtime and keeps prior state, and its
  destroy only releases that adapter.

Both stay first-party internal: they are imported from the `#core/layer` barrel
under the G3 admission list rather than re-exported as public API. A third party
reads `map.foliplus.layerApi` and does not need them.

## Filter sub-contract

Every filter-capable control — Heatmap, Measure, LayerControl's generic layer
filter, and any third-party plugin — uses the same public LayerApi filter
slots. A surface registers one host for its `(layerId, source)` slot with
`registerFilterHost({ layerId, source, contractVersion: 1, host })`; it writes
the author declaration with `setFilterDeclaration`, observes state with
`getFilterValue` / `getFilterSlot` / `getFilterModel`, and writes user intent,
reset, drop and revalidation only through
`dispatch({ kind: "filter" | "filterReset" | "filterDrop" | "filterRevalidate", ... })`.
`source` is a layer-level unique semantic channel, not a control-local label:
the built-in `generic` / `measure` names are reserved for LayerControl and
MeasureControl, and a third-party plugin must pick a stable unique name
(recommended: a reverse-domain or package prefix such as `com-acme-radius`).
Two active hosts cannot share one `(layerId, source)`; the second registration
is refused until the first is unregistered.
Core owns normalization, ownership, the `LayerDoc.layers[id].filter[source]`
record and host-callback error isolation. There is **no** public
`map.foliplus.filterStore` object, no `FilterStoreReader`, and no
`ensureFilterStore` / `FilterStore` export from the `#core/layer` barrel; the
internal store and runtime are not importable by plugins (the static guard
`map-api-mount-registry` / `filter-host-registration` fails on any such import;
the only internal-entry allowance is the LayerApi implementation owner binding
the persistence adapter).

Filter ownership is per map in core, independent of LayerControl. Without a
controller, the lightweight `LayerApi` stub delegates its filter members to the
same `FilterRuntime` with an in-memory adapter: Heatmap or Measure mounted alone
can declare, write, read, reset, drop and revalidate filters normally. Mounting
LayerController later binds the LayerDoc persistence adapter to that runtime and
flushes the standalone in-memory record into it. A standalone clear is tracked
per touched layer/source, so binding removes only those stale LayerDoc filter
slots (a whole-layer clear removes all old slots for that layer) while
untouched layers/sources already persisted remain. A cold runtime that only
mounted a host/declaration without mutating filters still loads the controller's
existing persisted filters. A controller teardown returns the runtime to memory
with its complete latest state. Binding a second controller while one is still
active does not copy the first controller's document into it.

The persisted `filter` slots share each layer's LayerDoc record with visibility,
opacity, zoom and label intents. An ordinary visibility/name/label save rewrites
the live intent/label projection but preserves only the stored **filter** slots
for ids it omits (never the old overrides/visible/opacity/zoom/label fields);
resetting the last non-filter intent therefore leaves only a filter-only row
`{ overrides: [], filter }` until the filter writer clears it. Deleting a layer
or calling `clearPersisted(id, "all")` clears the complete persisted user state
for that id — style intents/provenance, label config, and filter slots including
declarations — so a re-add or reload cannot revive the old tuning.

Permission rules, all answered with `LAYER_REASON.filter.*`:

- `filter` commits `value` to the slot's user intent (normalized by the host).
  The layer must exist or the slot must already have a host/declaration; an
  invalid AST is `filter.invalidValue`, a missing slot is `filter.unknownSource`.
  `{ ok: true, changed }` reports whether anything was committed.
- `filterReset` with `source` clears that source's intent (the declaration
  re-seeds); without `source` it clears the whole layer's intents **and
  declarations** (including a declaration-only layer with no persisted record).
  Whole-layer reset is repaint-free: it calls no host `apply`/`invalidate`/
  `publish`; the caller owns carrier teardown and notification.
- `filterDrop` removes the slot's value, declaration and host registration
  without repainting. It is allowed when a live host exists **or** when the core
  still holds stale owned/declaration state for the slot (a layer delete must
  clear a hostless persisted filter so a re-add cannot resurrect it); a live
  layer with no host and no state is `filter.notHostOwner`, an absent layer is
  `filter.unknownLayer`. No host callbacks run for a drop.
- `filterRevalidate` requires a live host and runs the host's `revalidate`
  transform (reported as `changed`); a host without one is a no-op success.

`FilterSourceHost` is a REGISTER-class contract: core wraps every host callback
in try/catch and reports a throw through `map.foliplus.onError?.("filter.hostError", error)`,
commands answer `{ ok: false, reason: "filter.hostError" }` and reads fall back
to `null`/empty. A throwing callback never escapes into another plugin, and one
failing host does not stop the remaining hosts of the same layer from being
replayed. Failures are not transactional: a throw before the commit
(`normalize`, `revalidate`) leaves the slot unchanged, while a throw after it
(`invalidate`, `apply`) keeps the committed value — there is no rollback; a
source `filterReset` has already removed the intent when it replays the
declaration. Callbacks: required `normalize`, `apply`, `invalidate`; optional
`publish`, `dimensions`, `counts`, `fields`, and `revalidate(current)` (the
surface-owned alignment transform). There is no `hasFields` callback: core
models presence through `dimensions`/`fields`.

Write-boundary purity: normalized, revalidated, restored and declared ASTs are
deep-frozen once and stored as that frozen reference; `getFilterValue` returns the
same reference without copying. Hosts hand off ownership of a fresh (or already
frozen) tree and must not mutate it after returning it. `getFilterModel` copies
and deep-freezes the host's `dimensions`/`fields` arrays and nested options, so
a consumer can never mutate the host's own data.

<!-- layer-filter-surface-start -->

| Symbol                         | Kind       | Contract                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FILTER_HOST_CONTRACT_VERSION` | vocabulary | The host callback contract version a surface passes as `contractVersion`; `capabilities.filter.hostContract` is the same literal.                                                                                                                                                                                                             |
| `FilterSourceHost`             | type       | The variant bits one surface supplies through `registerFilterHost`: required `normalize`/`apply`/`invalidate`; optional `publish`, `dimensions`, `counts`, `fields`, `revalidate(current)`.                                                                                                                                                   |
| `FilterRecord`                 | type       | The runtime filter record the store hands around: layer id -> namespace -> `{ touched, value }`. Its persisted home is `LayerDoc.layers[id].filter[source]`, stored per namespace as `{ value, owned }` (`FilterSlot`), never as this runtime shape.                                                                                          |
| `LayerFilter`                  | type       | The filter AST (and/or/atom/enum) or `undefined` for no filter.                                                                                                                                                                                                                                                                               |
| `LayerFilterModel`             | type       | What a filter panel renders for one source: dimensions, committed filter, kept and total counts and optional field-picker options. Deep-frozen detached pure data: the v7 `onField` write callback is gone; selecting a field is a `filterReset` command.                                                                                     |
| `FilterEnumDimension`          | type       | One enum dimension a host exposes: field, options, truncation and multi-select flags.                                                                                                                                                                                                                                                         |
| `FILTER_KIND`                  | vocabulary | The three leaf/dimension kinds persisted in filters (`enum` / `range` / `atom`).                                                                                                                                                                                                                                                              |
| `FILTER_SOURCE`                | vocabulary | The two built-in source slots (`measure` / `generic`), reserved for their first-party controls. Dynamic sources are an open namespace keyed by layer-level unique channel names and persisted under the store's `dynamic:` prefix; a third party uses a stable package/reverse-domain prefix, never a generic word or another control's name. |
| `isBuiltinFilterSource`        | helper     | True when a source name is one of the built-in slots; dynamic sources must not reuse those names (the heatmap registration refuses them).                                                                                                                                                                                                     |
| `parsePersistedFilter`         | helper     | Read one persisted filter node; an invalid node reads as no filter, never a partially-applied condition.                                                                                                                                                                                                                                      |
| `filterStep`                   | helper     | Slider step derived from the data precision of a range's bounds (decimals capped at 6; a degenerate range gets 1).                                                                                                                                                                                                                            |
| `deleteStaleFilter`            | helper     | Keep a filter only while its field (or a field-less tree) matches the effective field; otherwise delete it as stale.                                                                                                                                                                                                                          |
| `matchesValues`                | helper     | The one predicate over a field record and a filter AST: empty filter matches, and/or recurse, enum and numeric atoms stay strict.                                                                                                                                                                                                             |
| `LAYER_COMMAND`                | vocabulary | The named public command-kind vocabulary (`VISIBILITY`, `UI_INTENT`, `FILTER`, `FILTER_RESET`, `FILTER_DROP`, `FILTER_REVALIDATE`); `capabilities.commands` derives from the same members.                                                                                                                                                    |

<!-- layer-filter-surface-end -->

These names are exported from the `#core/layer` barrel for filter-capable
controls (the tier-barrel rule). Both first-party and third-party plugins obtain
filter state and writes only through the `LayerApi` rows above;
`window.foliplus.core.*` is not a contract and may disappear with a build. The
store's engine internals
(`buildFilterFeatures`, `filterLeafSet`, `normalizeFilter`, `pickFilterField`, ...)
are not part of this sub-contract: a first-party control that still needs one is
admitted explicitly in `test/js/guard/layer-public-surface.allowlist.json` with a
reason and a tracking card.

## Reading and writing

Read effective state from `view()`, `getLayer(id)`, `getVisibility(id)`,
`getStyle(id)` and `getPaint(id)`; `getVisibility(id)` answers
`VisibilityVerdict & { intentVisible } | null` - the six-factor verdict, the
stored user intent and the first failing reason in one read. Never reconstruct
state from panel DOM, row order or class names.

`getStyle(id)` returns the resolved declared / intent values, not a read-back
of the map paint. `getPaint(id)` is that read-back: it walks the live leaves and
reports what the map is drawing, so a direct `layer.setStyle()` / `setIcon()`
is visible there, while `getStyle(id)` keeps answering what the panel resolved.
The two answer different questions on purpose: intent versus drawn paint.

Writes go through the named
methods above; they are the only supported way to change layer state, and they
share the panel's funnel so the persisted document, map and panel stay in sync.

### Style sub-contract

`setStyle(id, patch)` is the one public style write and `getStyle(id)` the one
public style read. `patch` is a `LayerStylePatch`: an object grouped by style
domain, each domain optional.

```typescript
type LayerStylePatch = {
  label?: Partial<LabelConfig>; // isShown, field, color, size, format, isCollisionAvoided
  border?: Partial<{ color: string; weight: number }>; // stroke
};
```

One call is one commit: every named domain is validated before any is written;
when at least one changed, exactly one `LAYER_STYLE_CHANGED` is published and
the call returns true. An empty or wholly invalid patch, a no-op patch, an
unknown id, a detached panel or a missing capability returns false and
publishes nothing. Read the fresh value back through `getStyle(id)` - the
payload stays `{ id }`.

Extension is additive, never a new method: a future label field (for example a
label position) only extends `LabelConfig`; a new style domain adds one key to
`LayerStylePatch` and one `publicPatch` row to the core dimension registry
(`core/layer/command/dimensionRegistry.ts`), which is the single table that
routes a public patch domain to its owning dimension. `fill`, `icon`, `size`
and `zoomRange` are panel-owned today and are deliberately **not** exposed on
this patch until their programmatic write semantics are designed.

## Adding a consumer

A first-party control that reads or writes layer state is a consumer. Follow the
same order the panel does; each step points at the section that owns its detail
instead of repeating it.

1. **Entry.** Use `requireLayerApi(name, translate, map)` when the control cannot work
   without a real LayerControl panel, and `ensureLayerApi(map)` when the
   lightweight stub is enough (see Accessor helpers). A first-party control is
   one instance per map: the owner policy refuses a second instance before it
   can register a filter host, a layer id or a pane. A control that genuinely
   needs two instances must opt into `multi` and carry per-instance identity
   (see {doc}`event-bus`).
2. **Read.** Read effective state from `view()`, `getLayer(id)`,
   `getVisibility(id)` and `getStyle(id)`; `getVisibility(id)` also carries the
   user's stored choice as `intentVisible` (see Reading and writing). Never
   rebuild state from the panel DOM, row order or class names.
3. **Write.** Use the named LayerApi methods. `dispatch(command)` is the one
   command funnel (`capabilities.commands`): a `visibility` command changes
   state, a `uiIntent` command (such as `reveal`) is UI-only, and the four
   `filter*` commands are the only filter writes; it answers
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
   `createCanvas(...)`, and feature-detect a new slot through
   `api.capabilities` - `register.layerType` / `register.rowAction` for those
   deferred slots (extensions have no bit yet); a `false` bit is honest until
   the implementation lands (see Deferred v1 slots). Register a filter host only through
   `registerFilterHost` when the control owns filter state (see Filter
   sub-contract).
6. **Imports.** Import from `#core/layer` only through its barrel. An internal
   name needs an entry in
   `test/js/guard/layer-public-surface.allowlist.json` with a reason and a
   tracking card; a deep path import is rejected by `import-boundary`. Do not
   hold a reference to the layer registry or to the order document.

A control that only needs the public face adds no allowlist entry. The allowlist
is a burn-down list, not a second whitelist: an entry whose import disappears
fails the guard as stale.
