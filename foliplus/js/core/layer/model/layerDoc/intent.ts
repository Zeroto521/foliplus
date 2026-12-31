// core/layer/model/layerDoc/intent — the `intent` domain of the one LayerDoc record.
//
// The domain has two owners: the filter runtime (core) owns
// layers[id].filter[namespace], and LayerControl owns renamedNames plus the
// other per-layer dimensions (overrides, label, ...). Both register the same
// module-level codec, so one parser owns the slice. The codec understands the
// shared structure only: a string-only rename map, opaque per-layer entries and
// the filter slot envelope with its AST gate. It never names a control field.
import { parseFilterState } from "../filterIntent.js";
import { parsePersistedFilter } from "../filterParse.js";
import type { LayerFilterState } from "../type.js";
import { LAYER_DOC_DOMAIN, layerDocDomainDispose, layerDocDomainOf } from "./record.js";
import type { LayerIntentDoc, LayerIntentEntry } from "./type.js";
import type { DomainCodec, DomainHandle } from "#core/persistence/index.js";
import { isString } from "#core/value/index.js";
import { asObject } from "#platform/object.js";
import type { MapLike } from "#platform/type.js";

/** The intent slice's field names. The codec, the filter adapter, the panel
 *  projection and the path tables all spell them through this one table. */
const INTENT_FIELD = {
  LAYERS: "layers",
  RENAMED_NAMES: "renamedNames",
  FILTER: "filter",
} as const;

type IntentField = (typeof INTENT_FIELD)[keyof typeof INTENT_FIELD];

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
  const record = asObject(raw);
  if (!record) return undefined;
  const doc: LayerIntentDoc = {};
  const renamed = asObject(record[INTENT_FIELD.RENAMED_NAMES]);
  if (renamed) {
    const names: Record<string, string> = {};
    for (const [id, name] of Object.entries(renamed)) {
      if (isString(name)) names[id] = name;
    }
    doc[INTENT_FIELD.RENAMED_NAMES] = names;
  }
  const layers = asObject(record[INTENT_FIELD.LAYERS]);
  if (layers) {
    const entries: Record<string, LayerIntentEntry> = {};
    for (const [id, value] of Object.entries(layers)) {
      const entry = asObject(value);
      if (!entry) continue;
      const filter = parseFilterSlots(entry[INTENT_FIELD.FILTER]);
      const rest = { ...entry };
      delete rest[INTENT_FIELD.FILTER];
      entries[id] =
        filter === undefined ? rest : { ...rest, [INTENT_FIELD.FILTER]: filter };
    }
    doc[INTENT_FIELD.LAYERS] = entries;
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
  layerDocDomainOf(map, LAYER_DOC_DOMAIN.INTENT, INTENT_CODEC, writerTag);

/** Release one intent-domain writer. Other writers of the slice keep theirs. */
const layerIntentDomainDispose = (map: MapLike, writerTag: object): void => {
  layerDocDomainDispose(map, LAYER_DOC_DOMAIN.INTENT, INTENT_CODEC, writerTag);
};

export { INTENT_CODEC, INTENT_FIELD, layerIntentDomainDispose, layerIntentDomainOf };
export type { IntentField };
