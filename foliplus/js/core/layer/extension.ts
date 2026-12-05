// core/layer/extension — plugin-private state namespace, its id/size rules and pure doc writes.
// Third parties own an id-shaped key and an opaque JSON value. Core validates the
// key and the serialised size, never interprets the payload, and keeps every write
// as a pure doc -> doc step so the one apply funnel stays authoritative.

/** Reverse-domain plugin id; one namespace per third party, no top-level fields. */
const EXTENSION_ID_PATTERN = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;

/** One plugin's stored value limit: 64 * 1024 UTF-16 code units of the JSON
 *  text (what localStorage accounts), deliberately not UTF-8 bytes. */
const EXTENSION_MAX_BYTES = 64 * 1024;

type JsonPrimitive = string | number | boolean | null;
type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

interface ExtensionDoc {
  readonly extensions?: Record<string, JsonValue>;
}

const isExtensionId = (value: unknown): value is string =>
  typeof value === "string" && EXTENSION_ID_PATTERN.test(value);

const isExtensionMap = (value: unknown): value is Record<string, JsonValue> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Round-trip through JSON so undefined/functions/cycles cannot enter storage.
 *  Returns null on a non-serialisable or over-quota value (caller rejects). */
const normalizeExtensionValue = (value: unknown): JsonValue | null => {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string" || text.length > EXTENSION_MAX_BYTES) return null;
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
};

/** Entry-level repair: one bad plugin loses only its own slot. The warning names
 *  the plugin so a third party can diagnose its own bad value without losing the
 *  rest of the document. */
const sanitizeExtensionMap = (
  value: unknown,
  warn: (message: string, ...args: unknown[]) => void,
): Record<string, JsonValue> | undefined => {
  if (value === undefined) return undefined;
  if (!isExtensionMap(value)) return undefined;
  const out: Record<string, JsonValue> = {};
  for (const [key, raw] of Object.entries(value)) {
    const normalized = normalizeExtensionValue(raw);
    if (!isExtensionId(key) || normalized === null) {
      warn(`[layer-order] dropped extension entry "${key}" (bad id or value)`);
      continue;
    }
    out[key] = normalized;
  }
  return out;
};

/** One plugin's slot is written; every sibling keeps its own value by reference.
 *  The value is normalised before it reaches the doc so persist sees exactly what
 *  a reader will see after a load. */
const setExtension = <T extends ExtensionDoc>(
  doc: T,
  plugin: string,
  value: JsonValue,
): T => {
  const normalized = normalizeExtensionValue(value);
  if (normalized === null) return doc;
  return { ...doc, extensions: { ...(doc.extensions ?? {}), [plugin]: normalized } };
};

/** Uninstall is explicit: reinstalling a plugin must not silently lose its value.
 *  A missing plugin is a no-op (same reference) so applyOrder skips every effect. */
const clearExtension = <T extends ExtensionDoc>(doc: T, plugin: string): T => {
  if (!doc.extensions || !(plugin in doc.extensions)) return doc;
  const extensions = { ...doc.extensions };
  delete extensions[plugin];
  return { ...doc, extensions };
};

export type { JsonValue };
export {
  EXTENSION_MAX_BYTES,
  clearExtension,
  isExtensionId,
  isExtensionMap,
  normalizeExtensionValue,
  sanitizeExtensionMap,
  setExtension,
};
