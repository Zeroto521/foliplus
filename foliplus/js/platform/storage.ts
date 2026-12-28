// platform/storage — localStorage helpers for components and inline scripts.
//
// Two consumers, one module:
//   - foliplus components import it as `#platform/storage.js`;
//   - custom inline scripts have no module loader, so they read the same
//     helpers off `window.foliplus.platform.storage`. The shared runtime always
//     publishes all four names there (scopedStorageKey, loadRecord, saveRecord,
//     deleteRecord) through PUBLIC_RUNTIME_MODULES in
//     script/build/global-surface.mjs: a component importing only one name must
//     not tree-shake the rest out of that global.
//
// scopedStorageKey only builds the per-map key. loadRecord/saveRecord/
// deleteRecord own the localStorage I/O, the JSON encoding and the logged
// failure fallback (null / false / false). A component that owns a durable
// record should use the persistence kernel (#core/persistence) instead: it adds
// the version gate, debounce, retry and record ownership on top of these raw
// helpers. The versioned-envelope helpers and createPersisted were removed in
// favour of this split (#2395); these four names are the documented
// replacements.
//
// Stateless over window.localStorage; components reach these helpers through
// the shared runtime's `window.foliplus.platform.storage`, never an inlined copy.
//
// Parse boundary: `loadRecord` is the ONLY reader here, and its JSON.parse
// sits inside the try/catch - malformed stored JSON logs and returns null,
// never throws to the caller. `deleteRecord`/`saveRecord` failures are
// likewise swallowed to their false returns. Callers that need shape
// validation beyond "parses" validate at THEIR record boundary (the
// persistence kernel's envelope check, the filter parser's whole-tree
// refusal); this module guarantees encodability, not shape.
import { createLogger } from "./log.js";
import type { MapLike } from "./type.js";

/** Build the per-map localStorage key for one record; it touches no storage.
 *  Every persisted record is scoped to its map container
 *  (`foliplus_<suffix>_<mapId>`), so multi-map pages keep state separate and a
 *  new dimension extends the record instead of opening a new global key. This
 *  is the single source for the key shape: LayerControl's state key, the folder
 *  layout and the filter store all ask it. Do NOT write a `foliplus_*` key
 *  literal without this helper — the storage-key-scope guard rejects unscoped
 *  keys. */
const scopedStorageKey = (map: MapLike, suffix: string): string =>
  `foliplus_${suffix}_${map.getContainer().id}`;

/**
 * Read and parse a value from localStorage. Published on
 * `window.foliplus.platform.storage` for inline scripts.
 * @param key - localStorage key.
 * @param name - Caller component name, used as the log prefix.
 * @returns Parsed value, or null when missing/unreadable.
 */
const loadRecord = <T>(key: string, name = "foliplus"): T | null => {
  try {
    const data = window.localStorage.getItem(key);
    return data ? (JSON.parse(data) as T) : null;
  } catch (err) {
    createLogger(name).warn(`failed to load saved data (key=${key})`, err);
    return null;
  }
};

/**
 * Delete a key from localStorage. Published on
 * `window.foliplus.platform.storage` for inline scripts.
 * @param key - localStorage key.
 * @param name - Caller component name, used as the log prefix.
 * @returns Whether the key was deleted (false when the key didn't exist).
 */
const deleteRecord = (key: string, name = "foliplus"): boolean => {
  try {
    const existed = window.localStorage.getItem(key) !== null;
    window.localStorage.removeItem(key);
    return existed;
  } catch (err) {
    createLogger(name).warn(`failed to remove data (key=${key})`, err);
    return false;
  }
};

/**
 * Serialize and write a value to localStorage. Published on
 * `window.foliplus.platform.storage` for inline scripts.
 * @param key - localStorage key.
 * @param data - Value to persist (must be JSON-serializable).
 * @param name - Caller component name, used as the log prefix.
 * @returns Whether the value was actually written. False means the storage
 *  backend rejected the write (quota exhausted, private-mode restrictions) —
 *  callers that lose user data on a failed write can surface it.
 */
const saveRecord = (key: string, data: unknown, name = "foliplus"): boolean => {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch (err) {
    createLogger(name).warn(`failed to save data (key=${key})`, err);
    return false;
  }
};

export { loadRecord, deleteRecord, saveRecord, scopedStorageKey };
