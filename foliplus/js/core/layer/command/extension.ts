// core/layer/command/extension — reason codes and validation for the two extension writes.
// Shared by dispatch (which refuses to start a write) and the future LayerAPI
// (which reports the same rejection to third parties). No second size/id check.
import {
  EXTENSION_MAX_BYTES,
  isExtensionId,
  normalizeExtensionValue,
} from "../extension.js";

/** Stable codes a third party branches on; never parse their prose. */
const EXTENSION_REASON = Object.freeze({
  PLUGIN_ID_INVALID: "plugin_id_invalid",
  INVALID_VALUE: "invalid_value",
  OVER_QUOTA: "over_quota",
});

type ExtensionReason = (typeof EXTENSION_REASON)[keyof typeof EXTENSION_REASON];

/** Set needs a JSON value; clear only needs a valid id. Returns the first
 *  reason or null. Size is JSON.stringify().length in UTF-16 code units
 *  (localStorage accounting), not UTF-8 bytes. */
const extensionRejectionOf = (
  kind: "set" | "clear",
  plugin: unknown,
  value?: unknown,
): ExtensionReason | null => {
  if (!isExtensionId(plugin)) return EXTENSION_REASON.PLUGIN_ID_INVALID;
  if (kind !== "set") return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return EXTENSION_REASON.INVALID_VALUE;
  }
  if (typeof text !== "string") return EXTENSION_REASON.INVALID_VALUE;
  if (text.length > EXTENSION_MAX_BYTES) return EXTENSION_REASON.OVER_QUOTA;
  // Cycles and BigInt throw above; undefined-valued objects round-trip to a
  // different shape, so normalise once here and use that same rule in the doc.
  return normalizeExtensionValue(value) === null
    ? EXTENSION_REASON.INVALID_VALUE
    : null;
};

export { extensionRejectionOf };
