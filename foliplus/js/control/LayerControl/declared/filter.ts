// control/LayerControl/declared/filter — the filter an author declared on the
// layer itself.
//
// The per-layer `foliplus={"filter": ...}` declaration is normalised ONCE in
// Python (`normalise_layer_filter`) into CONF `data[].filter`, carried on the
// layer record's read-only `declaredFilter` slot. The committed filter lives in
// filterStore, which falls back to this declaration when the user has no
// intent; this module never sees the committed value.
// The trust boundary is CONF: the Python normaliser (not the JS reader) is the
// one shape judgement, so this module only reads that AST and never
// re-validates the shape — a second shape judgment here would be a second
// source for the same fact, and the dual-source the Python normaliser exists
// to prevent.
//
// Absent / `null` reads as "no declared filter" (`undefined`), the same state
// as no filter (distinct from a filter that matches nothing, which is an empty
// `and`/`or` node — still a filter).
import type { LayerFilter } from "#core/layer/index.js";

const readDeclaredFilter = (layer: {
  readonly declaredFilter?: LayerFilter | null;
}): LayerFilter | undefined => layer.declaredFilter ?? undefined;

export { readDeclaredFilter };
