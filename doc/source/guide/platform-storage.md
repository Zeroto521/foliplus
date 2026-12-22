# Platform storage

`window.foliplus.platform.storage` is the storage primitive the shared
JavaScript runtime publishes for code that has no module loader: custom inline
scripts, snippets injected into a map's HTML, and third-party code that only
receives `window.foliplus`. It is not a second persistence system — it is the
raw localStorage layer (per-map key scope, JSON encoding, failure fallback) that
foliplus itself uses.

This is the page-level entry point. The per-map API is `map.foliplus`; see
{doc}`layer-api` for its contract and {doc}`public-api` for the complete set of
entry points.

The shared runtime is inlined once per Figure and seeds the namespace
idempotently: `window.foliplus` and its `core`/`platform`/`ui` tiers with `||=`,
each module object (and each `ui` key) with `??=`. The first runtime on the page
wins, so a second map, a second Figure or a hot reload keeps the existing
objects instead of replacing them. Read the object; never assign a new one over
it.

```javascript
const storage = window.foliplus.platform.storage;
// { scopedStorageKey, loadRecord, saveRecord, removeRecord }
```

:::{note}
This is a **JavaScript-side API**. There is no Python counterpart: the helpers
exist only after the foliplus runtime has loaded in the browser, and the Python
object you build has no storage method. To use them, add a small JS block to the
map's HTML (see the example below).
:::

## The four helpers

| Helper             | Signature            | Returns     | Responsibility                                                                                                                                                                                                      |
| ------------------ | -------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scopedStorageKey` | `(map, suffix)`      | `string`    | Build the per-map key `foliplus_<suffix>_<mapId>` from `map.getContainer().id`. It touches no storage.                                                                                                              |
| `loadRecord<T>`    | `(key, name?)`       | `T or null` | Read the key and `JSON.parse` it. A missing (or empty) key returns `null` silently; corrupt JSON or a throwing backend returns `null` and logs a warning.                                                           |
| `saveRecord`       | `(key, data, name?)` | `boolean`   | `JSON.stringify` the value and write the key. Returns `false` when `JSON.stringify` throws (circular structure, `BigInt`) or the backend throws (quota, private mode, policy); the failure is logged, never thrown. |
| `removeRecord`     | `(key, name?)`       | `boolean`   | Delete the key. Returns whether it existed; `false` also covers a throwing backend, which is logged.                                                                                                                |

`map` is anything shaped like a Leaflet map (`{ getContainer: () => ({ id }) }`).
`name` is only the log prefix (default `"foliplus"`), never part of the key.

JSON rules decide what is stored: `undefined`, a function and a symbol have no
JSON representation. `JSON.stringify` returns `undefined` for such a value, the
backend coerces it to the string `"undefined"`, and `saveRecord` still reports
`true`; object properties holding them are dropped, and `NaN`/`Infinity` become
`null`. Pass plain data, and read the `false` return as "the write was rejected",
not as a validation verdict.

The per-map scope is what keeps two maps on one page apart: `foliplus_heatmap_<mapId>`
for one map is a different record from the same suffix on another. Always derive
keys through `scopedStorageKey`; a hand-written `foliplus_*` literal bypasses the
scope and is rejected by the storage-key-scope guard.

## Example

A custom inline control that remembers a panel position per map:

```html
<script>
  // Runs after the foliplus runtime and your map exist.
  const rememberPanelPosition = map => {
    const storage = window.foliplus?.platform?.storage;
    if (!storage) return; // the runtime or its storage module did not load

    const key = storage.scopedStorageKey(map, "acme_panel");

    // Restore: null when nothing (or nothing readable) was stored.
    const position = storage.loadRecord(key, "AcmePanel") ?? { left: 16, top: 16 };

    // Save after a move; false means the backend rejected the write.
    const ok = storage.saveRecord(key, position, "AcmePanel");
    if (!ok) console.warn("panel position was not persisted");

    // Forget the record.
    // storage.removeRecord(key, "AcmePanel");
  };

  // Call it with the Leaflet map instance your page created.
  // rememberPanelPosition(map);
</script>
```

The fallbacks are the contract, not an accident: an inline script should never
have to wrap these calls in `try`/`catch` just because localStorage is blocked.

## Migrating from the removed helpers

The versioned-envelope helpers (`loadVersioned`, `saveVersioned`,
`loadVersionedObject`, `saveVersionedObject`) and `createPersisted`, together
with the `Persisted` / `PersistedOpts` types, were removed from this module in
[#2395](https://github.com/Zeroto521/foliplus/pull/2395) (**Breaking** for custom
JS that imported them). The shared runtime publishes the four names above on
`window.foliplus.platform.storage`; the removed names are not on the global.

| Removed                                               | Inline replacement                                                                                                                                                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createPersisted({ save, debounceMs, onFlushError })` | Call `saveRecord` from your own save path; debounce with your own timer when the source is high-frequency, and flush on teardown. The old helper returned `schedule` / `flush` / `cancel`; define that shape yourself if you still need it. |
| `saveVersioned(key, { data, version, dataField })`    | `saveRecord(key, { version, [dataField]: data })`.                                                                                                                                                                                          |
| `loadVersioned(key, { dataField })`                   | `loadRecord(key)`, then accept a bare array or read `[dataField]` when it is an array. The old reader ignored `version`; validate it yourself.                                                                                              |
| `saveVersionedObject(key, { data, version })`         | `saveRecord(key, { version, data })`.                                                                                                                                                                                                       |
| `loadVersionedObject(key, { version, migrate })`      | `loadRecord(key)`, compare the stored `version` with yours, run your own migrator for an older payload, and discard an unknown version.                                                                                                     |

The old write-timing helper wrapped a `save()` callback with an optional
debounce and `schedule`/`flush`/`cancel`; it never owned the read side.

## Boundary with the persistence kernel

The kernel behind foliplus's own durable records (`core/persistence`) is an
internal mechanism: it owns in-memory authority, ordered queues, debounce,
retries, a version gate and per-owner field paths. Built-in controls register
their records with it, and they use it instead of these raw primitives.

An inline custom script that needs lightweight state of its own should use the
four primitives here and own its key naming and scope. Do not reach into the
kernel. If you are writing a foliplus component rather than an inline snippet,
import `#platform/storage.js` or use the kernel directly instead of reading the
window global.

## Contract notes

- **Synchronous.** Every helper returns immediately; there is no promise.
- **JSON only.** `saveRecord` runs `JSON.stringify`, `loadRecord` runs
  `JSON.parse`. A value JSON cannot represent (`undefined`, a function, a
  symbol) is written as the string `"undefined"` and the save still reports
  `true`; only a throwing `JSON.stringify` or backend returns `false`.
- **Errors are reported, not thrown.** The record helpers log through the
  foliplus logger and return their fallback (`null` / `false` / `false`).
- **`true` means accepted, not durable.** A backend that silently drops a write
  cannot be observed, so `saveRecord` can only report that no error was raised.
- **Keys are per origin.** localStorage is shared by every script on the page;
  the map id in the key is a naming convention, not a security boundary.
