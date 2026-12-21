// core/layer/model/layerDoc/intent — the `intent` domain of the one LayerDoc record.
//
// The domain has two owners: the filter runtime (core) owns
// layers[id].filter[namespace], and LayerControl owns renamedNames plus the
// other per-layer dimensions (overrides, label, ...). Both register the same
// module-level codec, so one parser owns the slice. The codec understands the
// shared structure only: a string-only rename map, opaque per-layer entries and
// the filter slot envelope with its AST gate. It never names a control field.
import { type LayerFilterState, parseFilterState } from "../filterIntent.js";
import { parsePersistedFilter } from "../filterParse.js";
import { layerDocDomainDispose, layerDocDomainOf } from "./record.js";
import type { LayerIntentDoc, LayerIntentEntry } from "./type.js";
import type { DomainCodec, DomainHandle } from "#core/persistence/index.js";
import type { MapLike } from "#platform/type.js";

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Shape gate plus AST gate for one layer's stored filter slots. The model
 *  owns the slot envelope (`parseFilterState`) and resolve owns the AST schema
 *  (`parsePersistedFilter`); this is the one place the two meet, so a slot
 *  written by another build (or hand-edited) cannot reach a filter host as a
 *  throwing AST. A `null` tombstone is a legal explicit clear and stays; an
 *  unparsable value is dropped alone, and an empty result reads as no filter. */
const parseFilterSlots = (raw: unknown): LayerFilterState | undefined => {
  const state = parseFilterState(raw);
  if (!state) return undefined;
  const out: LayerFilterState = {};
  for (const [namespace, slot] of Object.entries(state)) {
    if (slot.value === null) {
      out[namespace] = slot;
      continue;
    }
    const value = parsePersistedFilter(slot.value);
    if (value !== undefined) out[namespace] = { value, owned: true };
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** A present slice parses to a document; a non-object root is refused (the
 *  domain reads as missing and the next envelope write drops it). A layer entry
 *  keeps every dimension it does not own verbatim, and an unreadable filter
 *  slice is dropped alone. */
const parseIntent = (raw: unknown): LayerIntentDoc | undefined => {
  const data = asObject(raw);
  if (!data) return undefined;
  const doc: LayerIntentDoc = {};
  const renamed = asObject(data.renamedNames);
  if (renamed) {
    const names: Record<string, string> = {};
    for (const [id, name] of Object.entries(renamed)) {
      if (typeof name === "string") names[id] = name;
    }
    doc.renamedNames = names;
  }
  const layers = asObject(data.layers);
  if (layers) {
    const entries: Record<string, LayerIntentEntry> = {};
    for (const [id, value] of Object.entries(layers)) {
      const entry = asObject(value);
      if (!entry) continue;
      const filter = parseFilterSlots(entry.filter);
      const rest = { ...entry };
      delete rest["filter"];
      entries[id] = filter === undefined ? rest : { ...rest, filter };
    }
    doc.layers = entries;
  }
  return doc;
};

/** The one intent codec. Module-level identity: every owner on every map
 *  registers this same object, and the kernel rejects a second parser. */
const INTENT_CODEC: DomainCodec<LayerIntentDoc> = {
  parse: parseIntent,
  serialize: doc => doc,
};

/** The intent domain's owner capability for one logical writer on this map.
 *
 *  Every writer releases its own handle when its owner tears down (the layer
 *  projection at the control's teardown, the filter adapter when a controller
 *  unregisters). The kernel keeps the slice as opaque raw after the last
 *  release, so a later mount on the same map parses it again instead of
 *  inheriting a stale owner's paths. */
const layerIntentDomainOf = (
  map: MapLike,
  writerTag: object,
): DomainHandle<LayerIntentDoc> =>
  layerDocDomainOf(map, "intent", INTENT_CODEC, writerTag);

/** Release one intent-domain writer. Other writers of the slice keep theirs. */
const layerIntentDomainDispose = (map: MapLike, writerTag: object): void => {
  layerDocDomainDispose(map, "intent", INTENT_CODEC, writerTag);
};

export { INTENT_CODEC, layerIntentDomainDispose, layerIntentDomainOf };
