// core/persistence/storage — the kernel's one production I/O seam.
//
// The platform storage helpers own JSON parsing/stringifying and the per-key
// error handling; the kernel owns the record envelope and never touches
// window.localStorage itself. Keeping the port this thin is what lets the
// kernel tests run against an in-memory fake without a DOM.
import type { StoragePort } from "./type.js";
import { loadRecord, removeRecord, saveRecord } from "#platform/storage.js";

/** The record name used when a caller does not name its record. The kernel
 *  owner (`record.ts`) still spells the same fallback; it is being edited in
 *  another change, so this file only stops repeating it three times. */
const DEFAULT_RECORD_NAME = "persistence";

/** The production port over the platform localStorage helpers. */
const platformStorage: StoragePort = {
  read: (key, name) => loadRecord<unknown>(key, name ?? DEFAULT_RECORD_NAME),
  write: (key, value, name) => saveRecord(key, value, name ?? DEFAULT_RECORD_NAME),
  remove: (key, name) => removeRecord(key, name ?? DEFAULT_RECORD_NAME),
};

export { DEFAULT_RECORD_NAME, platformStorage };
