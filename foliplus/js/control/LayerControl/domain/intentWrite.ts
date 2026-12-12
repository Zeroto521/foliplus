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

/** One write to the intent store. Values are narrowed by the typed helpers at
 *  the call sites; the union keeps the write surface closed. */
type IntentWrite =
  | {
      readonly op: "setValue";
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | {
      readonly op: "set";
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | {
      readonly op: "setRaw";
      readonly id: string;
      readonly key: IntentKey;
      readonly value: unknown;
    }
  | { readonly op: "clear"; readonly id: string; readonly key: IntentKey }
  | { readonly op: "clearValue"; readonly id: string; readonly key: IntentKey }
  | { readonly op: "drop"; readonly id: string }
  | {
      readonly op: "seed";
      readonly key: IntentKey;
      readonly record: Record<string, unknown>;
    }
  | { readonly op: "mark"; readonly id: string; readonly override: LayerOverride }
  | { readonly op: "unmark"; readonly id: string; readonly override: LayerOverride }
  | { readonly op: "hydrate"; readonly source: LoadSource };

/** The one intent write entry. Returns the mutator's own result so callers keep
 *  their shape (drop/mark answer boolean, the rest void).
 *
 *  The three indexed-access casts restore the per-key correlation the union
 *  cannot express: set/setValue/seed are generic over the key while the union
 *  carries the erased value type; every call site still passes a value
 *  narrowed by LayerIntent[K], and never the strongest `as never`. */
const writeIntent = (
  intentStore: LayerIntentStore,
  write: IntentWrite,
): boolean | void => {
  switch (write.op) {
    case "setValue":
      return intentStore.setValue(
        write.id,
        write.key,
        write.value as NonNullable<LayerIntent[typeof write.key]>,
      );
    case "set":
      return intentStore.set(
        write.id,
        write.key,
        write.value as NonNullable<LayerIntent[typeof write.key]>,
      );
    case "setRaw":
      return intentStore.setRaw(write.id, write.key, write.value);
    case "clear":
      return intentStore.clear(write.id, write.key);
    case "clearValue":
      return intentStore.clearValue(write.id, write.key);
    case "drop":
      return intentStore.dropRow(write.id);
    case "seed":
      return intentStore.seedValues(
        write.key,
        write.record as Record<string, NonNullable<LayerIntent[typeof write.key]>>,
      );
    case "mark":
      return intentStore.mark(write.id, write.override);
    case "unmark":
      return intentStore.unmark(write.id, write.override);
    case "hydrate":
      return intentStore.loadFromPersisted(write.source);
  }
};

export { writeIntent };
