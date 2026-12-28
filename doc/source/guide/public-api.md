(public-api)=

# Public API for custom JS

Custom JavaScript reaches foliplus through two objects at different scopes.
Most scripts need `map.foliplus`; a script that has no map handle needs
`window.foliplus`.

## Two entry points

| You have                 | Entry point       | Scope                      | What it carries                                                             |
| ------------------------ | ----------------- | -------------------------- | --------------------------------------------------------------------------- |
| a map instance (`L.Map`) | `map.foliplus`    | one map                    | layer state, events, hints, owner registration                              |
| the page only            | `window.foliplus` | one page (every map on it) | the shared runtime; `platform.storage` is its only documented public module |

Both namespace objects are created on first use and never replaced: read them,
never assign a new object over them. The seed is idempotent, so a second map, a
second Figure or a hot reload keeps the first runtime's objects.

## Which one do I use?

- Reacting to layers, subscribing to events, showing a hint, reading a filter or
  registering a filter host: use `map.foliplus` (see {doc}`layer-api` and
  {doc}`event-bus`).
- Persisting a small record from an inline script: use
  `window.foliplus.platform.storage` (see {doc}`platform-storage`). The record
  key is still scoped to a map, so keep the map handle.
- Anything else on `window.foliplus` (`core`, `ui`, the flat geocode helpers):
  treat it as internal. `window.foliplus.core.*` is not a contract and may
  disappear with a build (see {doc}`layer-api`).

## Per-map API

`map.foliplus` is the per-map namespace. It has six members: four required, and
two optional ones that are present only when something assigns them (a host
hook and a provider-aware control).

| Member            | What a custom script may do                                     | Guide                   |
| ----------------- | --------------------------------------------------------------- | ----------------------- |
| `layerApi`        | read layer state, dispatch commands, register a filter host     | {doc}`layer-api`        |
| `events`          | subscribe, unsubscribe, read diagnostics (never emit)           | {doc}`event-bus`        |
| `hint`            | `set` / `clear` / `registerIcon`                                | {doc}`layer-api`        |
| `registerOwner`   | claim an event namespace and get a typed producer               | {doc}`event-bus`        |
| `geocodeProvider` | read this map's default provider (installed by `SearchControl`) | {doc}`geocode-provider` |
| `onError`         | assign a handler to observe a subscriber or style failure       | -                       |

Deliberately not mounted: `modes`, `interaction` and the retired `filterStore`.
Core owns the first two in per-map WeakMaps, and no third party gets a map-level
write handle to them (see {doc}`layer-api`).

:::{note}
One instance of each first-party control mounts per map: `defineControl`
declares the owner `single` by default, so a second instance of the same control
is refused with a hint before it builds DOM, a manager or a persistence record.
`registerOwner` keeps the `multi` default for third-party owners: their handles
share one identity and reference count. A component that opts into `multi` must
carry real per-instance identity (storage key, overlay/DOM id, mode key) - see
{doc}`event-bus`.
:::

## Page-level API

`window.foliplus` is the shared runtime for the whole page. Only
`platform.storage` is a declared public module; the rest is runtime plumbing
that first-party components use.

| Member                | Status                                                                                |
| --------------------- | ------------------------------------------------------------------------------------- |
| `platform`            | tier namespace; `storage` is its only public module (see below)                       |
| `core`                | implementation detail: no contract, may disappear with a build                        |
| `ui`                  | implementation detail: no contract, may disappear with a build                        |
| `BaseControl`         | published so a control can extend it; the JS extension contract is not documented yet |
| `isInitialized`       | runtime plumbing                                                                      |
| `version`             | published build version (`git describe`), same value as the artifact banner           |
| `runtimeFingerprint`  | the schema generation this JS bundle was built against                                |
| `contractFingerprint` | the schema generation the page's CONF was rendered with                               |
| `onError`             | optional host hook: the runtime reads it, a custom script may assign it               |
| `geocode`             | runtime plumbing used by first-party controls                                         |
| `reverseGeocode`      | runtime plumbing used by first-party controls                                         |
| `cacheSuggestion`     | runtime plumbing used by first-party controls                                         |
| `localeTables`        | per-Figure table injected by the Python header                                        |
| `componentTables`     | per-Figure table injected by the Python header                                        |

:::{note}
`window.foliplus.platform.storage` is the one public module: `scopedStorageKey`,
`loadRecord`, `saveRecord` and `deleteRecord` are documented in
{doc}`platform-storage`.
:::

:::{note}
There is no module-level hint registry on `window.foliplus` — the hint API is
per-map only (`map.foliplus.hint.set` / `clear` / `registerIcon`); the hint
module exports are internal to `#core/overlay`. A host page that wants a custom
hint icon registers it through the per-map `map.foliplus.hint.registerIcon`.
:::

:::{note}
`runtimeFingerprint` and `contractFingerprint` usually hold the same 12-hex value, and that
is the point: `runtimeFingerprint` is what the JS bundle expects (stamped at build time from
the config schema), while `contractFingerprint` is what the page actually
rendered (stamped by the Python package from this Figure's CONF schema dump).
The runtime compares them at startup; when they differ it warns about a schema
generation mismatch and reports it through `onError`. Equal values mean the
bundle and the page agree, not that one field is redundant.
:::

## Versioning

- `LayerApi.capabilities.version` is the API-shape version (see {doc}`layer-api`).
- Event names in `capabilities.events` only grow; the rest of the catalog is
  internal (see {doc}`event-bus`).
- `window.foliplus.version` is the build version, not an API-shape version.
  The four `platform.storage` names are the declared public surface.
