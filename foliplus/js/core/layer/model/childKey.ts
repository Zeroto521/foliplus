// core/layer/model/childKey — pure, stable child-layer key encoding and parsing.
//
// A group child is keyed as `layer:<parentKey>::<stable>`, where `stable` is the
// author-declared id (preferred) or `slot:N` (position fallback). `::` is reserved
// as the separator: an author id or a group id containing it is rejected rather
// than silently reinterpreted. There is no L.stamp, no content hash and no
// migration — main has never persisted a child key. A purely numeric author id
// is treated as stamp-shaped and rejected, never as an author declaration.
import { NODE_KEY_PREFIX } from "./kind.js";

const SEPARATOR = "::";
const SLOT_PREFIX = "slot:";
const SLOT_BODY = /^(0|[1-9]\d*)$/;
const STAMP_SHAPED = /^\d+$/;

interface ChildLayerKey {
  parentKey: string;
  authorId?: string;
  slot?: number;
}

/** A parent is a group key (its id must not contain the reserved separator),
 *  or another already well-formed child layer key (nested parents). */
const isParentKey = (key: string): boolean => {
  if (key.startsWith(NODE_KEY_PREFIX.GROUP)) {
    const id = key.slice(NODE_KEY_PREFIX.GROUP.length);
    return id.length > 0 && !id.includes(SEPARATOR);
  }
  if (key.startsWith(NODE_KEY_PREFIX.LAYER)) return parseChildLayerKey(key) !== null;
  return false;
};

/** Encode a child key. Returns null for any shape that cannot be parsed back
 *  unambiguously; callers must handle null instead of falling back to a stamp. */
const childLayerKey = (
  parentKey: string,
  authorId?: string,
  slot?: number,
): string | null => {
  if (typeof parentKey !== "string" || !isParentKey(parentKey)) return null;
  if (authorId !== undefined) {
    if (typeof authorId !== "string" || authorId.length === 0) return null;
    if (
      authorId.includes(SEPARATOR) ||
      authorId.startsWith(SLOT_PREFIX) ||
      STAMP_SHAPED.test(authorId)
    ) {
      return null;
    }
    return NODE_KEY_PREFIX.LAYER + parentKey + SEPARATOR + authorId;
  }
  if (!Number.isSafeInteger(slot) || (slot as number) < 0) return null;
  return NODE_KEY_PREFIX.LAYER + parentKey + SEPARATOR + SLOT_PREFIX + slot;
};

/** Strictly decode a child key. Root layer keys and malformed keys return null;
 *  no legacy or stamp-shaped key is accepted silently. */
const parseChildLayerKey = (key: string): ChildLayerKey | null => {
  if (typeof key !== "string" || !key.startsWith(NODE_KEY_PREFIX.LAYER)) return null;
  const body = key.slice(NODE_KEY_PREFIX.LAYER.length);
  const cut = body.lastIndexOf(SEPARATOR);
  if (cut <= 0) return null;
  const parentKey = body.slice(0, cut);
  const stable = body.slice(cut + SEPARATOR.length);
  if (!isParentKey(parentKey) || stable.length === 0) return null;
  if (stable.startsWith(SLOT_PREFIX)) {
    const digits = stable.slice(SLOT_PREFIX.length);
    if (!SLOT_BODY.test(digits)) return null;
    const slot = Number(digits);
    if (!Number.isSafeInteger(slot)) return null;
    return { parentKey, slot };
  }
  if (STAMP_SHAPED.test(stable)) return null;
  return { parentKey, authorId: stable };
};

export type { ChildLayerKey };
export { childLayerKey, parseChildLayerKey };
