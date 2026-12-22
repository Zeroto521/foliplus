# Platform storage

`window.foliplus.platform.storage` is the storage primitive the shared
JavaScript runtime publishes for code that has no module loader: custom inline
scripts, snippets injected into a map's HTML, and third-party code that only
receives `window.foliplus`. It is not a second persistence system — it is the
raw localStorage layer (per-map key scope, JSON encoding, failure fallback) that
foliplus itself uses.

The runtime is inlined once per page and seeds the namespace idempotently with
`??=`, so the first runtime on the page wins: a second map or a hot reload keeps
the existing object instead of replacing it. Read the object; never assign a new
one over it.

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

| Helper             | Signature                             | Returns     | Responsibility                                                                                                                                                                          |
| ------------------ | ------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scopedStorageKey` | `(map, suffix)`                       | `string`    | Build the per-map key `foliplus_<suffix>_<mapId>` from `map.getContainer().id`. It touches no storage.                                                                                  |
| `loadRecord<T>`    | `(key, name?)`                        | `T or null` | Read the key and `JSON.parse` it. Returns `null` when the key is missing, the JSON is corrupt, or the backend throws; a failure is logged.                                               |
| `saveRecord`       | `(key, data, name?)`                  | `boolean`   | `JSON.stringify` the value and write the key. Returns `false` when serialization or the backend throws (quota, private mode, policy); a failure is logged, never thrown.                  |
| `removeRecord`     | `(key, name?)`                        | `boolean`   | Delete the key. Returns whether it existed; `false` also covers a throwing backend, which is logged.                                                                                     |

`map` is anything shaped like a Leaflet map (`{ getContainer: () => ({ id }) }`).
`name` is only the log prefix (default `"foliplus"`), never part of the key.

The per-map scope is what keeps two maps on one page apart: `foliplus_heatmap_<mapId>`
for one map is a different record from the same suffix on another. Always derive
keys through `scopedStorageKey`; a hand-written `foliplus_*` literal bypasses the
scope and is rejected by the storage-key-scope guard.

## Example

A custom inline control that remembers a panel position per map:

```html
<script>
  // Runs after the foliplus runtime and your map exist.
  const map = /* your L.Map instance */;
  const storage = window.foliplus.platform.storage;
  if (!storage) return; // the runtime did not load

  const key = storage.scopedStorageKey(map, "acme_panel");

  // Restore: null when nothing (or nothing readable) was stored.
  const position = storage.loadRecord(key, "AcmePanel") ?? { left: 16, top: 16 };

  // Save after a move; false means the backend rejected the write.
  const ok = storage.saveRecord(key, position, "AcmePanel");
  if (!ok) console.warn("panel position was not persisted");

  // Forget the record.
  // storage.removeRecord(key, "AcmePanel");
</script>
```

The fallbacks are the contract, not an accident: an inline script should never
have to wrap these calls in `try`/`catch` just because localStorage is blocked.

## Migrating from `createPersisted`

The versioned-envelope helpers (`loadVersioned`, `saveVersioned`,
`loadVersionedObject`, `saveVersionedObject`) and `createPersisted` were removed
from this module; the global keeps publishing the four names above. The old
write-timing helper wrapped a `save()` callback with optional debounce and
`schedule`/`flush`/`cancel`; it never owned the read side.

| Removed                                      | Inline replacement                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `createPersisted({ save, debounceMs, ... })`  | Call `saveRecord` from your own save path; debounce yourself if the source is high-frequency.                           |
| `saveVersionedObject` / `loadVersionedObject` | Keep your own `{ version, data }` envelope, validate the version after `loadRecord`, and discard an unknown version.    |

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
  `JSON.parse`. A value that cannot be serialized fails the save (`false`).
- **Errors are reported, not thrown.** The record helpers log through the
  foliplus logger and return their fallback (`null` / `false` / `false`).
- **`true` means accepted, not durable.** A backend that silently drops a write
  cannot be observed, so `saveRecord` can only report that no error was raised.
- **Keys are per origin.** localStorage is shared by every script on the page;
  the map id in the key is a naming convention, not a security boundary.
