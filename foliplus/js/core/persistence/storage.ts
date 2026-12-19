// core/persistence/storage — the kernel's one production I/O seam.
//
// The platform storage helpers own JSON parsing/stringifying and the per-key
// error handling; the kernel owns the record envelope and never touches
// window.localStorage itself. Keeping the port this thin is what lets the
// kernel tests run against an in-memory fake without a DOM.
import type { StoragePort } from "./type.js";
import { loadRecord, removeRecord, saveRecord } from "#platform/storage.js";

/** The production port over the platform localStorage helpers. */
const platformStorage: StoragePort = {
  read: (key, name) => loadRecord<unknown>(key, name ?? "persistence"),
  write: (key, value, name) => saveRecord(key, value, name ?? "persistence"),
  remove: (key, name) => removeRecord(key, name ?? "persistence"),
};

export { platformStorage };
