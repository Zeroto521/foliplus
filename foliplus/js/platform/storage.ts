// platform/storage — localStorage helpers for components.
// localStorage helpers for foliplus components.
// Imported as `#platform/storage.js` (a namespace import by components).
// Stateless over window.localStorage, so it is safe to inline per-component.
import { createLogger } from "./log.js";

/** A minimal structural view of a Leaflet map: only the container id is needed
 *  to scope a storage key. Components pass their `map` (or a fake in tests);
 *  the helper never touches the map beyond `getContainer().id`. */
type MapLike = { getContainer: () => { id: string } };

/** Build the per-map localStorage key for one record. Every persisted record
 *  is scoped to its map container (`foliplus_<suffix>_<mapId>`), so multi-map
 *  pages keep state separate and a new dimension extends the record instead of
 *  opening a new global key. This is the single source for the key shape:
 *  LayerControl's state key, the folder layout and the filter store all ask it.
 *  Do NOT write a `foliplus_*` key literal without this helper — the
 *  storage-key-scope guard rejects unscoped keys. */
const scopedStorageKey = (map: MapLike, suffix: string): string =>
  `foliplus_${suffix}_${map.getContainer().id}`;

/**
 * Read and parse a value from localStorage.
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
 * Delete a key from localStorage.
 * @param key - localStorage key.
 * @param name - Caller component name, used as the log prefix.
 * @returns Whether the key was deleted (false when the key didn't exist).
 */
const removeRecord = (key: string, name = "foliplus"): boolean => {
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
 * Serialize and write a value to localStorage.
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

export { loadRecord, removeRecord, saveRecord, scopedStorageKey };
export type { MapLike };
