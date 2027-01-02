// control/LayerControl/domain/intentWrite — the one write entry of the intent domain
// control/LayerControl/domain/intentWrite - the one write entry of the intent domain.
//
// LayerIntentStore has ten mutators and the intent domain is persisted into the
// layer_doc intent section. Before this module every caller named a mutator
// directly, so a second write path could appear without any guard noticing. The
// union below is the whole write surface: callers describe the write, this
// switch is the only place a mutator is called, and the apply-domain guard pins
// that shape.
import type { LayerIntentStore } from "./layerIntentStore.js";
import type {
  IntentKey,
  LayerIntent,
  LayerOverride,
  LoadSource,
} from "#core/layer/index.js";

/** The nine write discriminants. The table is the only source of these strings:
 *  the union's `kind` members index it and the dispatch below switches on its
 *  members, so callers cannot carry a second literal copy of a kind. */
const INTENT_WRITE_KIND = {
  SET_VALUE: "setValue",
  SET: "set",
  SET_RAW: "setRaw",
  CLEAR: "clear",
  CLEAR_VALUE: "clearValue",
  DROP: "drop",
  MARK: "mark",
  UNMARK: "unmark",
  HYDRATE: "hydrate",
} as const;

/** One write to the intent store. Values are narrowed by the typed helpers at
 *  the call sites; the union keeps the write surface closed. */
type IntentWrite =
  | {
      readonly kind: typeof INTENT_WRITE_KIND.SET_VALUE;
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.SET;
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.SET_RAW;
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.CLEAR;
      readonly id: string;
      readonly key: IntentKey;
    }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.CLEAR_VALUE;
      readonly id: string;
      readonly key: IntentKey;
    }
  | { readonly kind: typeof INTENT_WRITE_KIND.DROP; readonly id: string }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.MARK;
      readonly id: string;
      readonly override: LayerOverride;
    }
  | {
      readonly kind: typeof INTENT_WRITE_KIND.UNMARK;
      readonly id: string;
      readonly override: LayerOverride;
    }
  | { readonly kind: typeof INTENT_WRITE_KIND.HYDRATE; readonly source: LoadSource };

/** The one intent write entry. Returns the mutator's own result so callers keep
 *  their shape (drop/mark answer boolean, the rest void).
 *
 *  The three indexed-access casts restore the per-key correlation the union
 *  cannot express: set/setValue are generic over the key while the union
 *  carries the erased value type; every call site still passes a value
 *  narrowed by LayerIntent[K], and never the strongest `as never`. */
const writeIntent = (
  intentStore: LayerIntentStore,
  write: IntentWrite,
): boolean | void => {
  switch (write.kind) {
    case INTENT_WRITE_KIND.SET_VALUE:
      return intentStore.setValue(
        write.id,
        write.key,
        write.value as NonNullable<LayerIntent[typeof write.key]>,
      );
    case INTENT_WRITE_KIND.SET:
      return intentStore.set(
        write.id,
        write.key,
        write.value as NonNullable<LayerIntent[typeof write.key]>,
      );
    case INTENT_WRITE_KIND.SET_RAW:
      return intentStore.setRaw(write.id, write.key, write.value);
    case INTENT_WRITE_KIND.CLEAR:
      return intentStore.clear(write.id, write.key);
    case INTENT_WRITE_KIND.CLEAR_VALUE:
      return intentStore.clearValue(write.id, write.key);
    case INTENT_WRITE_KIND.DROP:
      return intentStore.deleteRow(write.id);
    case INTENT_WRITE_KIND.MARK:
      return intentStore.mark(write.id, write.override);
    case INTENT_WRITE_KIND.UNMARK:
      return intentStore.unmark(write.id, write.override);
    case INTENT_WRITE_KIND.HYDRATE:
      return intentStore.loadFromPersisted(write.source);
  }
};

export { INTENT_WRITE_KIND, writeIntent };
